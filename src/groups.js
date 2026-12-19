'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TgApiError, TgNetworkError } = require('./tg');
const bd = require('./birthdays');
const { esc } = require('./tables');

const PERMS = { ping: false, birthdays_add: false, birthdays_del: false, birthdays_edit: false, birthdays_image_set: false,
  birthdays_setself: true, birthdays_setchat: false, edit_perms: false };
const SUB_PERM = { add: 'birthdays_add', del: 'birthdays_del', edit: 'birthdays_edit', image_set: 'birthdays_image_set', setself: 'birthdays_setself', setchat: 'birthdays_setchat' };
const CMD_RE = /^\/(\w+)(?:@(\w+))?(?:[ \t\r\n]+([\s\S]*))?$/;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const userName = u => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
const newRid = () => crypto.randomBytes(4).toString('hex');
class UserError extends Error {}

const methods = {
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
      for (const r of g.birthdays) if (!r.uid && u.username && (r.username || '').toLowerCase() === u.username.toLowerCase()) { r.uid = u.id; r.name = userName(u); }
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
    const p = g.perms[perm] || { all: PERMS[perm], allow: [], deny: [] };
    const match = lst => lst.some(e => (e.uid && e.uid === user.id) || (e.username && e.username.toLowerCase() === (user.username || '').toLowerCase()));
    if (match(p.allow)) return true;
    return p.all && !match(p.deny);
  },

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
    const mt = CMD_RE.exec(text.trim()); if (!mt) return;
    const cmd = mt[1].toLowerCase(), suffix = mt[2], args = (mt[3] || '').trim();
    if (suffix && suffix.toLowerCase() !== this.username.toLowerCase()) return;
    const ctx = { m, g, chat: chat.id, user: m.from, args, thread: m.is_topic_message ? m.message_thread_id : undefined };
    const fn = { ping: this.cmdPing, birthdays: this.cmdBirthdays, perms: this.cmdPerms, debug: this.cmdDebug, help: this.cmdHelp, start: this.cmdHelp }[cmd];
    if (fn) await fn.call(this, ctx);
  },
  reply(ctx, text, markup) { return this.send(ctx.chat, text, markup, { thread: ctx.thread, replyTo: ctx.m.message_id, silentFail: true }); },
  deny(ctx) { return this.reply(ctx, 'У вас нет прав на эту команду.'); },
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
  cmdHelp(ctx) { return this.reply(ctx, this.groupHelp()); },

  async cmdPing(ctx) {
    const g = ctx.g;
    if (!await this.allowed(g, 'ping', ctx.user)) return this.deny(ctx);
    const m = /^(\S+)\s*([\s\S]*)$/.exec(ctx.args);
    if (!m || m[1].toLowerCase() !== 'all') return this.reply(ctx, `Использование: <code>/ping@${this.username} all [текст]</code>`);
    const extra = m[2];
    const people = new Map();
    for (const [sid, mem] of Object.entries(g.members)) people.set(+sid, mem.n);
    try { for (const a of await this.api.call('getChatAdministrators', { chat_id: ctx.chat })) if (!a.user.is_bot && !people.has(a.user.id)) people.set(a.user.id, userName(a.user)); }
    catch (e) { if (!(e instanceof TgApiError || e instanceof TgNetworkError)) throw e; }
    if (!people.size) return this.reply(ctx, 'Пока я никого не знаю в этой группе.');
    const ids = [...people.keys()]; const per = Math.max(1, +this.cfg.ping_per_message);
    for (let i = 0; i < ids.length; i += per) {
      let body = ids.slice(i, i + per).map(x => `<a href="tg://user?id=${x}">${esc(people.get(x))}</a>`).join(' ');
      if (i === 0 && extra) body = esc(extra) + '\n' + body;
      await this.send(ctx.chat, body, undefined, { thread: ctx.thread, silentFail: true });
      if (i + per < ids.length) await sleep(this.cfg.ping_delay_sec * 1000);
    }
    try {
      const total = await this.api.call('getChatMemberCount', { chat_id: ctx.chat });
      if (total > people.size + 1) await this.reply(ctx, `Упомянуто ${people.size} из ${total - 1}: остальные ещё не писали в чат при мне.`);
    } catch (e) { if (!(e instanceof TgApiError || e instanceof TgNetworkError)) throw e; }
  },

  async cmdBirthdays(ctx) {
    const g = ctx.g, user = ctx.user;
    const m = /^(\S+)\s*([\s\S]*)$/.exec(ctx.args);
    if (!m) return this.reply(ctx, this.groupHelp());
    const sub = m[1].toLowerCase(), rest = m[2];
    if (SUB_PERM[sub] && !await this.allowed(g, SUB_PERM[sub], user)) return this.deny(ctx);
    const today = this.now(g.id);
    const fn = { add: this.bdAdd, del: this.bdDel, edit: this.bdEdit, info: this.bdInfo, image_set: this.bdImageSet, setself: this.bdSetself, setchat: this.bdSetchat }[sub];
    if (!fn) return this.reply(ctx, `Неизвестная подкоманда. Список: <code>/help@${this.username}</code>`);
    try { await fn.call(this, ctx, rest, today); }
    catch (e) { if (e instanceof UserError) return this.reply(ctx, `⚠️ ${esc(e.message)}`); throw e; }
  },
  takeTarget(ctx, rest) {
    const m = /^\s*(@\S+)\s*([\s\S]*)$/.exec(rest);
    if (m) return [this.resolve(ctx.g, m[1]), m[2]];
    const t = this.replyTarget(ctx); if (t) return [t, rest.trim()];
    throw new UserError('Укажите пользователя: @username (или ответьте командой на его сообщение)');
  },
  async done(ctx, text) {
    try { await this.sendCard(ctx, text); }
    catch (e) { this.log.error('card: ' + (e && e.stack)); await this.reply(ctx, text); }
  },
  async sendCard(ctx, caption) {
    const g = ctx.g; const today = this.now(g.id); let bg = null;
    if (g.image) { const p = path.join(this.cfg.dataDir, 'groups', g.image); if (fs.existsSync(p)) bg = p; }
    const png = await bd.renderCard(g.birthdays, `Дни рождения — ${g.title || 'группа'}`, bg, today, this.fonts);
    await this.sendFile(ctx.chat, 'birthdays.png', png, 'image/png', { caption, photo: true, thread: ctx.thread, replyTo: ctx.m.message_id });
  },
  parseDateGreeting(rest, today) {
    const m = /^\s*(\S+)\s*([\s\S]*)$/.exec(rest);
    if (!m) throw new UserError('Укажите дату: dd.mm.yyyy или dd.mm');
    let d, mo, y;
    try { [d, mo, y] = bd.parseDate(m[1], new Date(Date.UTC(today.year, 0, 1))); } catch (e) { throw new UserError(e.message); }
    return [d, mo, y, bd.stripQuotes(m[2]) || null];
  },
  nickOf(t) { return t.username ? '@' + t.username : t.name; },
  async bdAdd(ctx, rest, today) {
    const g = ctx.g; let t; [t, rest] = this.takeTarget(ctx, rest);
    const [d, mo, y, gr] = this.parseDateGreeting(rest, today);
    if (bd.findRecord(g, t.uid, t.username)) throw new UserError(`Для ${this.nickOf(t)} уже есть запись — используйте edit.`);
    g.birthdays.push({ rid: newRid(), uid: t.uid, username: t.username, name: t.name, day: d, month: mo, year: y, greeting: gr });
    this.store.saveGroup(g.id);
    const note = t.uid ? '' : '\nЭтого пользователя бот ещё не видел — поздравлю обычным @упоминанием.';
    await this.done(ctx, `Добавлено: ${esc(bd.displayNick(t))} — ${bd.fmtDate({ day: d, month: mo, year: y })}${note}`);
  },
  async bdDel(ctx, rest) {
    const g = ctx.g; const [t] = this.takeTarget(ctx, rest);
    const r = bd.findRecord(g, t.uid, t.username);
    if (!r) throw new UserError('Записи о дне рождения этого пользователя нет.');
    g.birthdays.splice(g.birthdays.indexOf(r), 1); this.store.saveGroup(g.id);
    await this.done(ctx, `🗑 Удалено: ${esc(bd.displayNick(r))}`);
  },
  async bdEdit(ctx, rest, today) {
    const g = ctx.g; let t; [t, rest] = this.takeTarget(ctx, rest);
    const [d, mo, y, gr] = this.parseDateGreeting(rest, today);
    const r = bd.findRecord(g, t.uid, t.username);
    if (!r) throw new UserError('Записи о дне рождения этого пользователя нет — используйте add.');
    Object.assign(r, { day: d, month: mo, year: y }); if (gr) r.greeting = gr;
    this.store.saveGroup(g.id);
    await this.done(ctx, `Изменено: ${esc(bd.displayNick(r))} — ${bd.fmtDate(r)}`);
  },
  async bdSetself(ctx, rest, today) {
    const g = ctx.g, u = ctx.user;
    const [d, mo, y, gr] = this.parseDateGreeting(rest, today);
    let r = bd.findRecord(g, u.id, u.username);
    if (!r) { r = { rid: newRid() }; g.birthdays.push(r); }
    Object.assign(r, { uid: u.id, username: u.username || null, name: userName(u), day: d, month: mo, year: y });
    if (gr || !('greeting' in r)) r.greeting = gr;
    this.store.saveGroup(g.id);
    await this.done(ctx, `Записал вашу дату: ${bd.fmtDate(r)}`);
  },
  async bdInfo(ctx, rest, today) {
    const g = ctx.g;
    if (!rest.trim()) return this.done(ctx, `Дни рождения: ${g.birthdays.length}`);
    const [t] = this.takeTarget(ctx, rest);
    const r = bd.findRecord(g, t.uid, t.username);
    if (!r) throw new UserError('Записи о дне рождения этого пользователя нет.');
    const na = bd.nextAge(r, today);
    await this.done(ctx, `<b>${esc(bd.displayNick(r))}</b>\nДата: ${bd.fmtDate(r)}${na ? ` (исполнится ${na})` : ''}\nПоздравление: ${esc(r.greeting || this.cfg.default_greeting)}`);
  },
  async bdImageSet(ctx) {
    const g = ctx.g, m = ctx.m;
    const src = (m.photo || m.document) ? m : (m.reply_to_message || {});
    let fid = null;
    if (src.photo) fid = src.photo[src.photo.length - 1].file_id;
    else if (((src.document || {}).mime_type || '').startsWith('image/')) fid = src.document.file_id;
    if (!fid) throw new UserError('Приложите картинку к команде или ответьте командой на сообщение с картинкой.');
    const info = await this.api.call('getFile', { file_id: fid });
    const data = await this.api.download(info.file_path);
    const ext = (info.file_path.includes('.') ? info.file_path.split('.').pop() : 'jpg').toLowerCase().slice(0, 4);
    const name = `${g.id}_bg_${Math.floor(Date.now() / 1000)}.${ext}`;
    const old = g.image;
    fs.writeFileSync(path.join(this.cfg.dataDir, 'groups', name), data);
    g.image = name; this.store.saveGroup(g.id);
    if (old) { try { fs.unlinkSync(path.join(this.cfg.dataDir, 'groups', old)); } catch {} }
    await this.done(ctx, '🖼 Фон обновлён.');
  },
  async bdSetchat(ctx, rest) {
    const g = ctx.g; const arg = rest.trim(); let target;
    if (arg) {
      if (!/^-?\d+$/.test(arg)) throw new UserError('Укажите числовой id чата или выполните команду в нужном чате/теме.');
      try { await this.api.call('getChat', { chat_id: parseInt(arg, 10) }); } catch (e) { if (e instanceof TgApiError) throw new UserError('Не вижу такой чат — добавьте туда бота.'); throw e; }
      target = { chat_id: parseInt(arg, 10), thread_id: null };
    } else target = { chat_id: ctx.chat, thread_id: ctx.thread === undefined ? null : ctx.thread };
    g.congrats = target; this.store.saveGroup(g.id);
    await this.done(ctx, `📍 Поздравления будут приходить сюда: чат <code>${target.chat_id}</code>${target.thread_id ? `, тема ${target.thread_id}` : ''}`);
  },

  // ---- /perms
  async cmdPerms(ctx) {
    const g = ctx.g;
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
    await this.reply(ctx, `Права обновлены: ${names.join(', ')} — ${action} ${who2.join(' ')}`);
  },

  // ---- /debug
  async cmdDebug(ctx) {
    const g = ctx.g;
    if (!await this.privileged(ctx.chat, ctx.user)) return this.deny(ctx);
    const m = /^(\S*)\s*([\s\S]*)$/.exec(ctx.args); const sub = m[1].toLowerCase(), rest = m[2].trim();
    if (sub === 'congrats') {
      const now = this.now(g.id); let recs;
      if (rest.toLowerCase() === 'all') recs = [...g.birthdays];
      else if (rest) {
        let d, mo; try { [d, mo] = bd.parseDate(rest, new Date(Date.UTC(now.year, 0, 1))); } catch (e) { return this.reply(ctx, `⚠️ ${esc(e.message)}`); }
        recs = g.birthdays.filter(r => r.day === d && r.month === mo);
      } else recs = bd.dueOn(g.birthdays, now);
      const n = await this.sendCongrats(g, recs, now);
      return this.reply(ctx, `🧪 Отправлено поздравлений: ${n} (куда: ${JSON.stringify(g.congrats || 'эта группа')})`);
    }
    if (sub === 'time') {
      if (rest === '' || rest.toLowerCase() === 'reset') {
        this.vclock.delete(g.id); this.vsent.delete(g.id); const n = this.now(g.id);
        return this.reply(ctx, `Виртуальные часы сброшены. Сейчас: ${n.year}-${String(n.month).padStart(2, '0')}-${String(n.day).padStart(2, '0')} ${String(n.hour).padStart(2, '0')}:${String(n.minute).padStart(2, '0')}`);
      }
      const mt = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(rest);
      if (!mt) return this.reply(ctx, 'Формат: <code>/debug time 2026-12-31 08:59</code> или <code>reset</code>');
      this.vclock.set(g.id, this.localToEpoch(+mt[1], +mt[2], +mt[3], +mt[4], +mt[5]) - Date.now());
      this.vsent.set(g.id, new Set());
      return this.reply(ctx, `Виртуальное время для этой группы: ${rest} (идёт вперёд в реальном темпе; повторные поздравления не помечаются в конфиге)`);
    }
    if (sub === 'members') {
      const lines = Object.entries(g.members).map(([sid, mm]) => `${sid} — ${esc((mm.u ? '@' + mm.u + ' ' : '') + mm.n)}`);
      return this.reply(ctx, `Известно участников: ${lines.length}\n${lines.slice(0, 60).join('\n')}`);
    }
    if (sub === 'dump') { await this.sendFile(ctx.chat, `group_${g.id}.json`, Buffer.from(JSON.stringify(g, null, 1), 'utf8'), 'application/json', { thread: ctx.thread }); return; }
    return this.reply(ctx, '<code>congrats [dd.mm|all]</code>, <code>time YYYY-MM-DD HH:MM|reset</code>, <code>members</code>, <code>dump</code>');
  },

  async sendCongrats(g, recs, d) {
    const tgt = g.congrats || { chat_id: g.id, thread_id: null }; let sent = 0;
    for (const r of recs) {
      try { await this.send(tgt.chat_id, bd.renderGreeting(r, d, this.cfg), undefined, { thread: tgt.thread_id || undefined }); sent++; }
      catch (e) { if (!(e instanceof TgApiError)) throw e; this.log.warn(`Поздравление не отправлено (${g.id}): ${e.message}`); }
      await sleep(1000);
    }
    return sent;
  },
  async schedulerLoop() {
    while (!this.stopped) {
      await sleep(this.cfg.scheduler_interval_sec * 1000);
      try { await this.tick(); } catch (e) { this.log.error('scheduler: ' + (e && e.stack)); }
    }
  },
  async tick() {
    for (const gid of this.store.groupIds()) {
      const g = this.store.group(gid);
      if (!g.active || !g.birthdays.length) continue;
      const now = this.now(gid);
      if (now.hour * 60 + now.minute < this.cfg.birthday_hour * 60 + this.cfg.birthday_minute) continue;
      const dkey = `${now.year}-${String(now.month).padStart(2, '0')}-${String(now.day).padStart(2, '0')}`;
      const virtual = this.vclock.has(gid);
      if (virtual && !this.vsent.has(gid)) this.vsent.set(gid, new Set());
      const done = virtual ? this.vsent.get(gid) : new Set(g.sent[dkey] || []);
      for (const r of bd.dueOn(g.birthdays, now)) {
        if (done.has(virtual ? dkey + r.rid : r.rid)) continue;
        try { await this.sendOne(g, r, now); } catch (e) { if (e instanceof TgNetworkError) break; throw e; }
        if (virtual) done.add(dkey + r.rid);
        else {
          (g.sent[dkey] = g.sent[dkey] || []).push(r.rid);
          for (const k of Object.keys(g.sent).sort().slice(0, -5)) delete g.sent[k];
          this.store.saveGroup(gid);
        }
      }
    }
  },
  async sendOne(g, r, d) {
    const tgt = g.congrats || { chat_id: g.id, thread_id: null };
    try { await this.send(tgt.chat_id, bd.renderGreeting(r, d, this.cfg), undefined, { thread: tgt.thread_id || undefined }); }
    catch (e) {
      if (!(e instanceof TgApiError)) throw e;
      this.log.warn(`Поздравление ${g.id} не отправлено: ${e.message}`);
      if (e.code === 403) { g.active = false; this.store.saveGroup(g.id); }
    }
    await sleep(1000);
  },
};

module.exports = { methods, PERMS };
