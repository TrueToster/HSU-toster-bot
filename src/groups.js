'use strict';
// Ядро групповой части: учёт участников, права, настройки группы, маршрутизация команд к функциям (features/).
// Методы подмешиваются в Bot.
const { TgApiError, TgNetworkError } = require('./tg');
const bd = require('./birthdays');
const { esc } = require('./tables');
const { fmt, HELP_HEAD, HELP_CORE } = require('./texts');
const { sleep, userName, UserError } = require('./util');
const fs = require('fs');
const path = require('path');

const CORE_PERMS = { edit_perms: false, edit_settings: false };
const ON_WORDS = ['on', 'вкл', 'true', '1', 'enable', 'yes'];
const OFF_WORDS = ['off', 'выкл', 'false', '0', 'disable', 'no'];
const CMD_RE = /^\/(\w+)(?:@(\w+))?(?:[ \t\r\n]+([\s\S]*))?$/;

const methods = {
  // ---- функции (features)
  featureEnabled(g, name) {
    const ov = (g.settings && g.settings.features) || {};
    if (name in ov) return !!ov[name];
    const f = this.featureByName.get(name);
    const d = this.cfg.feature_defaults || {};
    return !!(name in d ? d[name] : f.default);
  },
  permDefaults() {
    const d = { ...CORE_PERMS };
    for (const f of this.features) Object.assign(d, f.perms);
    return d;
  },
  debugHelpItems() {
    const items = ['<code>time YYYY-MM-DD HH:MM|reset</code>', '<code>members</code>', '<code>dump</code>'];
    for (const f of this.features) items.push(...f.debugHelp);
    return items;
  },
  async notifyClock(g) {
    for (const f of this.features) { try { await f.onClockChange(g); } catch (e) { this.log.error(`feature ${f.name}.onClockChange: ${e && e.stack}`); } }
  },
  // папка данных функции для группы: data/features/<функция>/<id группы>/ (создаётся при обращении)
  featureDir(g, name) {
    const p = path.join(this.cfg.dataDir, 'features', name, String(g.id));
    fs.mkdirSync(p, { recursive: true });
    return p;
  },
  // небольшой словарь настроек функции внутри JSON группы (после изменения вызовите store.saveGroup)
  featureData(g, name) {
    g.data = g.data || {};
    return (g.data[name] = g.data[name] || {});
  },
  groupHelp(g) {
    const parts = [fmt(HELP_HEAD, { bot: this.username })];
    for (const f of this.features) if (!g || this.featureEnabled(g, f.name)) { const h = f.help(); if (h) parts.push(h); }
    parts.push(fmt(HELP_CORE, {
      bot: this.username, dev: this.cfg.developer_usernames[0],
      perms: Object.keys(this.permDefaults()).map(p => `<code>${p}</code>`).join(', '),
      features: this.features.map(f => `<code>${f.name}</code>`).join(', '),
      debug: this.debugHelpItems().map(x => `<code>/debug@${this.username}</code> ${x}`).join('\n'),
    }));
    return parts.join('\n\n');
  },

  // ---- учёт групп / участников
  touchGroup(chat) {
    const g = this.store.group(chat.id); let changed = false;
    for (const [k, v] of [['title', chat.title || ''], ['username', chat.username || null], ['type', chat.type]]) if (g[k] !== v) { g[k] = v; changed = true; }
    if (!g.active) { g.active = true; changed = true; }
    if (changed) this.store.saveGroup(chat.id);
    return g;
  },
  seeUser(g, u) {
    if (!u || u.is_bot) return;
    const rec = { u: u.username || null, n: userName(u) }; const cur = g.members[String(u.id)];
    if (!cur || cur.u !== rec.u || cur.n !== rec.n) {
      g.members[String(u.id)] = rec;
      for (const f of this.features) { try { f.onUserSeen(g, u); } catch (e) { this.log.error(`feature ${f.name}.onUserSeen: ${e && e.stack}`); } }
      this.store.saveGroup(g.id);
    }
  },
  async onMyMember(ev) {
    const chat = ev.chat; if (chat.type === 'private') return;
    const st = ev.new_chat_member.status; const g = this.store.group(chat.id);
    if (st === 'member' || st === 'administrator') {
      const was = g.active && g.title; this.touchGroup(chat);
      if (!was) await this.send(chat.id, `👋 Привет! Список команд: <code>/help@${this.username}</code>`, undefined, { silentFail: true });
    } else if (st === 'left' || st === 'kicked') { g.active = false; this.store.saveGroup(chat.id); }
  },
  async onChatMember(ev) {
    const g = this.touchGroup(ev.chat); const nm = ev.new_chat_member;
    if (nm.status === 'left' || nm.status === 'kicked') { if (delete g.members[String(nm.user.id)]) this.store.saveGroup(ev.chat.id); }
    else this.seeUser(g, nm.user);
  },

  // ---- права
  async ownerId(chatId) {
    const c = this.creators.get(chatId);
    if (c && Date.now() - c[0] < 300000) return c[1];
    try {
      for (const a of await this.api.call('getChatAdministrators', { chat_id: chatId }))
        if (a.status === 'creator') { this.creators.set(chatId, [Date.now(), a.user.id]); return a.user.id; }
    } catch (e) { if (!(e instanceof TgApiError || e instanceof TgNetworkError)) throw e; }
    return null;
  },
  async privileged(chatId, user) { return this.isDev(user) || user.id === await this.ownerId(chatId); },
  async allowed(g, perm, user) {
    if (await this.privileged(g.id, user)) return true;
    const p = g.perms[perm] || { all: this.permDefaults()[perm], allow: [], deny: [] };
    const match = lst => lst.some(e => (e.uid && e.uid === user.id) || (e.username && e.username.toLowerCase() === (user.username || '').toLowerCase()));
    if (match(p.allow)) return true;
    return p.all && !match(p.deny);
  },

  // ---- разбор сообщения
  async onGroup(m) {
    const chat = m.chat; const g = this.touchGroup(chat);
    if (m.migrate_to_chat_id) { this.store.moveGroup(chat.id, m.migrate_to_chat_id); return; }
    if (m.from) this.seeUser(g, m.from);
    for (const nu of m.new_chat_members || []) this.seeUser(g, nu);
    if (m.left_chat_member && delete g.members[String(m.left_chat_member.id)]) this.store.saveGroup(chat.id);
    if (m.reply_to_message && m.reply_to_message.from) this.seeUser(g, m.reply_to_message.from);
    let text = m.text !== undefined ? m.text : (m.caption || '');
    const ents = m.text !== undefined ? m.entities : m.caption_entities;
    const spans = [];
    for (const e of ents || []) if (e.type === 'text_mention') { this.seeUser(g, e.user); spans.push([e.offset, e.length, `@#${e.user.id}`]); }
    for (const [off, len, rep] of spans.sort((a, b) => b[0] - a[0])) text = text.slice(0, off) + rep + text.slice(off + len);
    for (const f of this.features) if (this.featureEnabled(g, f.name)) { try { await f.onMessage(g, m); } catch (e) { this.log.error(`feature ${f.name}.onMessage: ${e && e.stack}`); } }
    // мастера (кнопочный вариант): следующее сообщение пользователя уходит в ожидающий обработчик
    const wkey = m.from ? `${chat.id}:${m.from.id}` : null; const w = wkey && this.inputWait.get(wkey);
    if (w) {
      this.inputWait.delete(wkey);
      if (Date.now() <= w.until && !/^\//.test(text.trim())) {
        const ctx0 = { m, g, chat: chat.id, user: m.from, args: text, thread: m.is_topic_message ? m.message_thread_id : undefined };
        try { await w.fn(m, text.trim(), ctx0); } catch (e) { this.log.error('input handler: ' + (e && e.stack)); }
        return;
      }
    }
    const mt = CMD_RE.exec(text.trim()); if (!mt) return;
    const cmd = mt[1].toLowerCase(), suffix = mt[2], args = (mt[3] || '').trim();
    if (suffix && suffix.toLowerCase() !== this.username.toLowerCase()) return;
    const ctx = { m, g, chat: chat.id, user: m.from, args, thread: m.is_topic_message ? m.message_thread_id : undefined };
    const core = { perms: this.cmdPerms, settings: this.cmdSettings, debug: this.cmdDebug, help: this.cmdHelp, start: this.cmdHelp }[cmd];
    if (core) return core.call(this, ctx);
    const f = this.featureByCmd.get(cmd);
    if (f) {
      if (!this.featureEnabled(g, f.name))
        return this.reply(ctx, `🚫 Функция «${esc(f.title)}» отключена в этой группе. Включить может владелец группы: <code>/settings@${this.username} ${f.name} on</code>`);
      await f.handle(cmd, ctx);
    }
  },
  // ждать следующее сообщение этого пользователя в этом чате (до ttl секунд); команды (/...) отменяют ожидание
  awaitInput(ctx, fn, ttl = 300) { this.inputWait.set(`${ctx.chat}:${ctx.user.id}`, { fn, until: Date.now() + ttl * 1000 }); },
  cancelInput(ctx) { this.inputWait.delete(`${ctx.chat}:${ctx.user.id}`); },
  async groupCallback(cq) {
    const chat = cq.message.chat; const g = this.touchGroup(chat); this.seeUser(g, cq.from);
    const mt = /^f:([a-z_]+):([\s\S]*)$/.exec(cq.data || ''); let alert;
    try {
      const f = mt && this.featureByName.get(mt[1]);
      if (!f) alert = 'Эта кнопка устарела.';
      else if (!this.featureEnabled(g, f.name)) alert = `Функция «${f.title}» отключена в этой группе.`;
      else alert = await f.onCallback(cq, g, mt[2], { chat: chat.id, mid: cq.message.message_id, user: cq.from, thread: cq.message.is_topic_message ? cq.message.message_thread_id : undefined, g });
    } catch (e) { this.log.error(`callback ${cq.data}: ${e && e.stack}`); alert = 'Внутренняя ошибка'; }
    const ans = { callback_query_id: cq.id };
    if (typeof alert === 'string') { ans.text = alert; ans.show_alert = true; }
    try { await this.api.call('answerCallbackQuery', ans, { retries: 0 }); } catch { /* ignore */ }
  },
  // папка данных группы: data/groups/<id>/ (рядом с groups/<id>.json)
  groupDir(g) { const p = path.join(this.cfg.dataDir, 'groups', String(g.id)); fs.mkdirSync(p, { recursive: true }); return p; },
  docSpace(g) { const { DocSpace } = require('./docs/engine'); return new DocSpace(this.groupDir(g), this.cfg.docs_limits || {}); },
  // отправить файл пользователю в личку; false — если бот не может ему писать
  async sendToUser(uid, name, data, mime, caption) {
    try { await this.sendFile(uid, name, data, mime, { caption }); return true; }
    catch (e) { if (e instanceof TgApiError) return false; throw e; }
  },
  // файл из сообщения (вложение или reply на сообщение с файлом) -> { name, data } | null
  async fetchDocument(m, maxBytes) {
    const d = m.document || (m.reply_to_message && m.reply_to_message.document); if (!d) return null;
    if (d.file_size && d.file_size > maxBytes) throw new UserError(`Файл слишком большой (максимум ${Math.round(maxBytes / 1048576)} МБ).`);
    const info = await this.api.call('getFile', { file_id: d.file_id });
    const data = await this.api.download(info.file_path);
    if (data.length > maxBytes) throw new UserError(`Файл слишком большой (максимум ${Math.round(maxBytes / 1048576)} МБ).`);
    return { name: d.file_name || 'file', data };
  },
  reply(ctx, text, markup) { return this.send(ctx.chat, text, markup, { thread: ctx.thread, replyTo: ctx.m.message_id, silentFail: true }); },
  deny(ctx) { return this.reply(ctx, '⛔ У вас нет прав на эту команду.'); },
  resolve(g, tok) {
    if (tok.startsWith('@#')) { const uid = parseInt(tok.slice(2), 10); const mem = g.members[String(uid)] || {}; return { uid, username: mem.u || null, name: mem.n || String(uid) }; }
    const name = tok.replace(/^@/, '');
    for (const [sid, mem] of Object.entries(g.members)) if ((mem.u || '').toLowerCase() === name.toLowerCase()) return { uid: +sid, username: mem.u, name: mem.n };
    return { uid: null, username: name, name };
  },
  replyTarget(ctx) {
    const r = ctx.m.reply_to_message;
    if (r && r.from && !r.from.is_bot) return { uid: r.from.id, username: r.from.username || null, name: userName(r.from) };
    return null;
  },
  resolve(g, tok) {
    if (tok.startsWith('@#')) { const uid = parseInt(tok.slice(2), 10); const mem = g.members[String(uid)] || {}; return { uid, username: mem.u || null, name: mem.n || String(uid) }; }
    const name = tok.replace(/^@/, '');
    for (const [sid, mem] of Object.entries(g.members)) if ((mem.u || '').toLowerCase() === name.toLowerCase()) return { uid: +sid, username: mem.u, name: mem.n };
    return { uid: null, username: name, name };
  },
  replyTarget(ctx) {
    const r = ctx.m.reply_to_message;
    if (r && r.from && !r.from.is_bot) return { uid: r.from.id, username: r.from.username || null, name: userName(r.from) };
    return null;
  },
  takeTarget(ctx, rest) {
    const m = /^\s*(@\S+)\s*([\s\S]*)$/.exec(rest);
    if (m) return [this.resolve(ctx.g, m[1]), m[2]];
    const t = this.replyTarget(ctx); if (t) return [t, rest.trim()];
    throw new UserError('Укажите пользователя: @username (или ответьте командой на его сообщение)');
  },
  cmdHelp(ctx) { return this.reply(ctx, this.groupHelp(ctx.g)); },

  // ---- /settings
  async cmdSettings(ctx) {
    const g = ctx.g;
    const toks = ctx.args.replace(/,/g, ' ').split(/\s+/).filter(Boolean); const low = toks.map(t => t.toLowerCase());
    const ai = low.findIndex(t => ON_WORDS.includes(t) || OFF_WORDS.includes(t));
    if (!toks.length || low[0] === 'list' || ai < 0) {
      const lines = this.features.map(f => `${this.featureEnabled(g, f.name) ? '🟢' : '⚪'} <code>${f.name}</code> — ${esc(f.title)}`);
      return this.reply(ctx, `⚙️ <b>Настройки группы</b>\n${lines.join('\n')}\n\nИзменить (владелец и @${this.cfg.developer_usernames[0]}): <code>/settings@${this.username} birthdays,ping off</code> или <code>on</code>`);
    }
    if (!await this.allowed(g, 'edit_settings', ctx.user)) return this.deny(ctx);
    const names = low.slice(0, ai), on = ON_WORDS.includes(low[ai]);
    const bad = names.filter(n => !this.featureByName.has(n));
    if (!names.length || bad.length) return this.reply(ctx, `Неизвестные функции: ${esc(bad.join(', ') || '—')}\nДоступны: ${[...this.featureByName.keys()].join(', ')}`);
    g.settings = g.settings || {}; g.settings.features = g.settings.features || {};
    const was = {}; for (const n of names) was[n] = this.featureEnabled(g, n);
    for (const n of names) g.settings.features[n] = on;
    this.store.saveGroup(g.id);
    for (const n of names) if (was[n] !== on) { try { const f = this.featureByName.get(n); if (on) f.onEnable(g); else f.onDisable(g); } catch (e) { this.log.error(`feature ${n}.onEnable/onDisable: ${e && e.stack}`); } }
    await this.reply(ctx, `✅ ${on ? 'Включено' : 'Отключено'}: ${names.join(', ')}`);
  },

  // ---- /perms
  async cmdPerms(ctx) {
    const g = ctx.g; const PERMS = this.permDefaults();
    if (!await this.allowed(g, 'edit_perms', ctx.user)) return this.deny(ctx);
    const toks = ctx.args.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
    const who = e => (e.username ? '@' + e.username : String(e.uid));
    if (!toks.length || toks[0].toLowerCase() === 'list') {
      const lines = Object.entries(PERMS).map(([name, dflt]) => {
        const p = g.perms[name] || { all: dflt, allow: [], deny: [] };
        const parts = [p.all ? 'все' : `владелец и @${this.cfg.developer_usernames[0]}`, ...p.allow.map(e => '+' + who(e)), ...p.deny.map(e => '−' + who(e))];
        return `<code>${name}</code>: ${esc(parts.join(', '))}`;
      });
      return this.reply(ctx, '🔐 <b>Права</b>\n' + lines.join('\n'));
    }
    const low = toks.map(t => t.toLowerCase());
    const ai = low.findIndex(t => t === 'add' || t === 'del');
    if (ai < 1 || ai === toks.length - 1) return this.reply(ctx, `Использование: <code>/perms@${this.username} право1,право2 add|del @user1 @user2|all</code>`);
    const names = low.slice(0, ai), action = low[ai], who2 = toks.slice(ai + 1);
    const bad = names.filter(n => !(n in PERMS));
    if (bad.length) return this.reply(ctx, `Неизвестные права: ${esc(bad.join(', '))}\nДоступны: ${Object.keys(PERMS).join(', ')}`);
    const everyone = who2.some(w => w.toLowerCase() === 'all');
    const targets = who2.filter(w => w.toLowerCase() !== 'all' && w.startsWith('@')).map(w => this.resolve(g, w));
    const junk = who2.filter(w => w.toLowerCase() !== 'all' && !w.startsWith('@'));
    if (junk.length) return this.reply(ctx, `Не понял: ${esc(junk.join(' '))} (пользователи указываются как @username или all)`);
    for (const n of names) {
      const p = g.perms[n] = g.perms[n] || { all: PERMS[n], allow: [], deny: [] };
      if (everyone) { p.all = action === 'add'; p.allow = []; p.deny = []; }
      const same = (e, t) => (t.uid && e.uid === t.uid) || (t.username && (e.username || '').toLowerCase() === t.username.toLowerCase());
      for (const t of targets) {
        p.allow = p.allow.filter(e => !same(e, t)); p.deny = p.deny.filter(e => !same(e, t));
        const ent = { uid: t.uid, username: t.username };
        if (action === 'add') p.allow.push(ent); else if (p.all) p.deny.push(ent);
      }
    }
    this.store.saveGroup(g.id);
    await this.reply(ctx, `✅ Права обновлены: ${names.join(', ')} — ${action} ${who2.join(' ')}`);
  },

  // ---- /debug
  async cmdDebug(ctx) {
    const g = ctx.g;
    if (!await this.privileged(ctx.chat, ctx.user)) return this.deny(ctx);
    const m = /^(\S*)\s*([\s\S]*)$/.exec(ctx.args); const sub = m[1].toLowerCase(), rest = m[2].trim();
    if (sub === 'time') {
      if (rest === '' || rest.toLowerCase() === 'reset') {
        this.vclock.delete(g.id); await this.notifyClock(g); const n = this.now(g.id);
        return this.reply(ctx, `🕒 Виртуальные часы сброшены. Сейчас: ${n.year}-${String(n.month).padStart(2, '0')}-${String(n.day).padStart(2, '0')} ${String(n.hour).padStart(2, '0')}:${String(n.minute).padStart(2, '0')}`);
      }
      const mt = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(rest);
      if (!mt) return this.reply(ctx, 'Формат: <code>/debug time 2026-12-31 08:59</code> или <code>reset</code>');
      this.vclock.set(g.id, this.localToEpoch(+mt[1], +mt[2], +mt[3], +mt[4], +mt[5]) - Date.now());
      await this.notifyClock(g);
      return this.reply(ctx, `🕒 Виртуальное время для этой группы: ${rest} (идёт вперёд в реальном темпе; повторные поздравления не помечаются в конфиге)`);
    }
    if (sub === 'members') {
      const lines = Object.entries(g.members).map(([sid, mm]) => `${sid} — ${esc((mm.u ? '@' + mm.u + ' ' : '') + mm.n)}`);
      return this.reply(ctx, `👥 Известно участников: ${lines.length}\n${lines.slice(0, 60).join('\n')}`);
    }
    if (sub === 'dump') { await this.sendFile(ctx.chat, `group_${g.id}.json`, Buffer.from(JSON.stringify(g, null, 1), 'utf8'), 'application/json', { thread: ctx.thread }); return; }
    for (const f of this.features) if (this.featureEnabled(g, f.name) && await f.debug(sub, rest, ctx)) return;
    return this.reply(ctx, '🧪 ' + this.debugHelpItems().join(', '));
  },

  // ---- планировщик
  async schedulerLoop() {
    while (!this.stopped) {
      await sleep(this.cfg.scheduler_interval_sec * 1000);
      try { await this.tick(); } catch (e) { this.log.error('scheduler: ' + (e && e.stack)); }
    }
  },
  async tick() {
    for (const gid of this.store.groupIds()) {
      const g = this.store.group(gid);
      if (!g.active) continue;
      for (const f of this.features) {
        if (!this.featureEnabled(g, f.name)) continue;
        try { await f.tick(g); } catch (e) { this.log.error(`feature ${f.name}.tick: ${e && e.stack}`); }
      }
    }
  },
};

module.exports = { methods };
