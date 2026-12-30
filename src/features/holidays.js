'use strict';
// Функция «Праздники»: поздравления с общими праздниками. Базовые есть у всех групп (можно отключить или поменять текст),
// свои добавляются командой /holidays add.
const { Feature } = require('./index');
const { TgApiError, TgNetworkError } = require('../tg');
const bd = require('../birthdays');
const { esc } = require('../tables');
const { fmt, HELP_HOLIDAYS } = require('../texts');
const { sleep, splitArgs, UserError } = require('../util');

// id -> [название, день, месяц, поздравление по умолчанию]
const PRESETS = {
  ny: ['Новый год', 1, 1, '🎄 С Новым годом! Счастья, здоровья и исполнения желаний! 🎆'],
  jan14: ['Старый Новый год', 14, 1, '🎊 Со Старым Новым годом! Пусть всё задуманное сбудется! ✨'],
  feb23: ['23 февраля', 23, 2, '🎖 С Днём защитника Отечества! Крепкого здоровья и мирного неба! 🇷🇺'],
  mar8: ['8 Марта', 8, 3, '🌷 С 8 Марта! Весны, цветов и отличного настроения! 💐'],
  apr1: ['День смеха', 1, 4, '🤡 С Днём смеха! Сегодня никому не верим! 😄'],
  sep1: ['День знаний', 1, 9, '📚 С Днём знаний! Лёгкой учёбы и интересных открытий! 🔔'],
};
// время поздравления по умолчанию у базовых праздников (у остальных — birthday_hour:birthday_minute из конфига)
const PRESET_TIME = { ny: '00:00' };
const SUBS_EDIT = new Set(['on', 'off', 'add', 'del', 'edit', 'reset', 'setchat', 'time', 'ping']);
const pad = n => String(n).padStart(2, '0');
const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

class Holidays extends Feature {
  constructor(bot) {
    super(bot);
    this.name = 'holidays'; this.title = 'Праздники (/holidays)'; this.default = true;
    this.perms = { holidays_edit: false }; this.commands = ['holidays'];
    this.debugHelp = ['<code>holiday [id|all]</code> — отправить поздравление с праздником сейчас'];
    this.vsent = new Map();
    return this;
  }
  help() { return fmt(HELP_HOLIDAYS, { bot: this.username }); }

  // ---- данные
  data(g) {
    const d = this.featureData(g, this.name);
    d.off = d.off || []; d.custom = d.custom || []; d.greetings = d.greetings || {}; d.sent = d.sent || {}; d.next = d.next || 1;
    d.time = d.time || {};   // id -> "HH:MM" (своё время поздравления)
    d.ping = d.ping || {};   // id -> "all" | [ {uid, username, name}, ... ]; нет записи = никого не упоминать
    return d;
  }
  defaultTime(id) { return PRESET_TIME[id] || `${pad(this.cfg.birthday_hour)}:${pad(this.cfg.birthday_minute)}`; }
  catalog(g) {
    const d = this.data(g); const items = [];
    for (const [id, [name, day, month, gr]] of Object.entries(PRESETS))
      items.push({ id, name, day, month, custom: false, greeting: d.greetings[id] || gr, on: !d.off.includes(id), time: d.time[id] || this.defaultTime(id), ping: d.ping[id] });
    for (const c of d.custom) items.push({ id: c.id, name: c.name, day: c.day, month: c.month, custom: true, greeting: c.greeting, on: !d.off.includes(c.id), time: d.time[c.id] || this.defaultTime(c.id), ping: d.ping[c.id] });
    items.sort((a, b) => a.month - b.month || a.day - b.day || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return items;
  }
  fmtDate(h) { return `${pad(h.day)}.${pad(h.month)}`; }
  find(g, hid) {
    const h = this.catalog(g).find(x => x.id === String(hid || '').toLowerCase());
    if (!h) throw new UserError(`Нет праздника с id «${hid || ''}». Список: /holidays`);
    return h;
  }

  // ---- команда
  async handle(cmd, ctx) {
    const g = ctx.g; const toks = splitArgs(ctx.args);
    const sub = toks.length ? toks[0].toLowerCase() : 'list'; const rest = toks.slice(1);
    if (SUBS_EDIT.has(sub) && !await this.allowed(g, 'holidays_edit', ctx.user)) return this.deny(ctx);
    const fn = { list: this.subList, on: this.subOnoff, off: this.subOnoff, add: this.subAdd, del: this.subDel, edit: this.subEdit, reset: this.subReset, setchat: this.subSetchat, time: this.subTime, ping: this.subPing }[sub];
    if (!fn) return this.reply(ctx, `Неизвестная подкоманда. Список: <code>/help@${this.username}</code>`);
    try { await fn.call(this, ctx, sub, rest); }
    catch (e) { if (e instanceof UserError) return this.reply(ctx, `⚠️ ${esc(e.message)}`); throw e; }
  }
  pingLabel(h) {
    const p = h.ping;
    if (p === 'all') return ' 📣все';
    if (p && p.length) return ' 📣' + p.map(x => (x.username ? '@' + x.username : x.name)).join(',');
    return '';
  }
  async subList(ctx) {
    const g = ctx.g; const lines = this.catalog(g).map(h => `${h.on ? '🟢' : '⚪'} <code>${h.id}</code> ${this.fmtDate(h)} ${h.time} — ${esc(h.name)}${h.custom ? ' (свой)' : ''}${this.pingLabel(h)}`);
    const tgt = g.congrats;
    const where = !tgt ? 'в эту группу' : `в чат <code>${tgt.chat_id}</code>${tgt.thread_id ? `, тема ${tgt.thread_id}` : ''}`;
    await this.reply(ctx, `🎉 <b>Праздники</b> (поздравляю ${where})\n<i>id, дата, время</i>\n${lines.join('\n')}\n\nТекст: <code>/holidays@${this.username} edit &lt;id&gt; "текст"</code>, время: <code>time &lt;id&gt; ЧЧ:ММ</code>, упоминания: <code>ping &lt;id&gt; none|all|@user1 @user2</code>`);
  }
  async subTime(ctx, sub, rest) {
    const g = ctx.g;
    if (rest.length < 2) throw new UserError('Формат: /holidays time <id> ЧЧ:ММ (или default — вернуть время по умолчанию)');
    const h = this.find(g, rest[0]); const val = rest[1].trim().toLowerCase(); const d = this.data(g);
    if (val === 'default') delete d.time[h.id];
    else {
      const m = /^(\d{1,2}):(\d{2})$/.exec(val);
      if (!m || +m[1] > 23 || +m[2] > 59) throw new UserError('Время должно быть в формате ЧЧ:ММ, например 00:00 или 09:30');
      d.time[h.id] = `${pad(+m[1])}:${m[2]}`;
    }
    this.store.saveGroup(g.id);
    await this.reply(ctx, `⏰ ${esc(h.name)}: поздравление в ${this.find(g, h.id).time}`);
  }
  async subPing(ctx, sub, rest) {
    const g = ctx.g;
    if (rest.length < 2) throw new UserError('Формат: /holidays ping <id> none | all | @user1 @user2 …');
    const h = this.find(g, rest[0]); const val = rest.slice(1); const d = this.data(g); const v0 = val[0].toLowerCase(); let msg;
    if (['none', 'no', 'off', 'нет', 'никого'].includes(v0)) { delete d.ping[h.id]; msg = 'никого не упоминать'; }
    else if (['all', 'все', 'всех'].includes(v0)) { d.ping[h.id] = 'all'; msg = 'упоминать всех известных боту участников'; }
    else {
      const people = [];
      for (const tok of val.flatMap(r => r.replace(/,/g, ' ').split(/\s+/).filter(Boolean))) {
        if (!tok.startsWith('@')) throw new UserError('Укажите none, all или список @username (можно @#id).');
        people.push(this.resolve(g, tok));
      }
      d.ping[h.id] = people.map(p => ({ uid: p.uid, username: p.username, name: p.name }));
      msg = 'упоминать ' + people.map(p => esc(p.username ? '@' + p.username : p.name)).join(', ');
    }
    this.store.saveGroup(g.id);
    await this.reply(ctx, `📣 ${esc(h.name)}: ${msg}`);
  }
  async subOnoff(ctx, sub, rest) {
    const g = ctx.g;
    if (!rest.length) throw new UserError('Укажите id праздников через пробел/запятую или all');
    const ids = rest.flatMap(r => r.replace(/,/g, ' ').split(/\s+/).filter(Boolean));
    const targets = ids.map(i => i.toLowerCase()).join() === 'all' ? this.catalog(g).map(h => h.id) : ids.map(i => this.find(g, i).id);
    const d = this.data(g);
    for (const t of targets) {
      if (sub === 'off' && !d.off.includes(t)) d.off.push(t);
      if (sub === 'on' && d.off.includes(t)) d.off.splice(d.off.indexOf(t), 1);
    }
    this.store.saveGroup(g.id);
    await this.reply(ctx, `✅ ${sub === 'on' ? 'Включено' : 'Отключено'}: ${targets.join(', ')}`);
  }
  async subAdd(ctx, sub, rest) {
    const g = ctx.g;
    if (rest.length < 2) throw new UserError('Формат: /holidays add dd.mm "Название" ["Поздравление"]');
    let day, mo; try { [day, mo] = bd.parseDate(rest[0]); } catch (e) { throw new UserError(e.message); }
    const name = rest[1].trim();
    const greeting = rest.length > 2 && rest[2].trim() ? rest[2].trim() : `🎉 С праздником — ${name}!`;
    const d = this.data(g); const id = 'c' + d.next++;
    d.custom.push({ id, name, day, month: mo, greeting });
    this.store.saveGroup(g.id);
    await this.reply(ctx, `✅ Добавлено: <code>${id}</code> ${pad(day)}.${pad(mo)} — ${esc(name)}`);
  }
  async subDel(ctx, sub, rest) {
    const g = ctx.g; const h = this.find(g, rest[0]);
    if (!h.custom) throw new UserError(`Базовый праздник нельзя удалить — только отключить: /holidays off ${h.id}`);
    const d = this.data(g);
    d.custom = d.custom.filter(c => c.id !== h.id); if (d.off.includes(h.id)) d.off.splice(d.off.indexOf(h.id), 1);
    this.store.saveGroup(g.id);
    await this.reply(ctx, `🗑 Удалено: ${esc(h.name)}`);
  }
  async subEdit(ctx, sub, rest) {
    const g = ctx.g;
    if (rest.length < 2) throw new UserError('Формат: /holidays edit <id> ["dd.mm"] "Новое поздравление" (дату можно менять только у своих праздников)');
    const h = this.find(g, rest[0]); let args = rest.slice(1); let newDate = null;
    if (args.length >= 2 || (args.length === 1 && /^\d/.test(args[0]) && args[0].includes('.') && args[0].length <= 5)) {
      try { const [day, mo] = bd.parseDate(args[0]); newDate = [day, mo]; args = args.slice(1); } catch (e) { throw new UserError(e.message); }
    }
    if (newDate && !h.custom) throw new UserError('У базового праздника можно менять только текст.');
    const text = args.length ? args[0].trim() : ''; const d = this.data(g);
    if (h.custom) { const c = d.custom.find(x => x.id === h.id); if (newDate) [c.day, c.month] = newDate; if (text) c.greeting = text; }
    else if (text) d.greetings[h.id] = text;
    this.store.saveGroup(g.id);
    await this.reply(ctx, `✏️ Изменено: ${esc(h.name)}`);
  }
  async subReset(ctx, sub, rest) {
    const g = ctx.g; const h = this.find(g, rest[0]);
    if (h.custom) throw new UserError('Сброс текста работает только у базовых праздников.');
    delete this.data(g).greetings[h.id]; this.store.saveGroup(g.id);
    await this.reply(ctx, `↩️ Текст «${esc(h.name)}» сброшен к стандартному.`);
  }
  async subSetchat(ctx, sub, rest) {
    const g = ctx.g; let target;
    if (rest.length) {
      if (!/^-?\d+$/.test(rest[0])) throw new UserError('Укажите числовой id чата или выполните команду в нужном чате/теме.');
      try { await this.api.call('getChat', { chat_id: parseInt(rest[0], 10) }); } catch (e) { if (e instanceof TgApiError) throw new UserError('Не вижу такой чат — добавьте туда бота.'); throw e; }
      target = { chat_id: parseInt(rest[0], 10), thread_id: null };
    } else target = { chat_id: ctx.chat, thread_id: ctx.thread === undefined ? null : ctx.thread };
    g.congrats = target; this.store.saveGroup(g.id);   // общий чат поздравлений (дни рождения + праздники)
    await this.reply(ctx, `📍 Поздравления (дни рождения и праздники) будут приходить сюда: чат <code>${target.chat_id}</code>${target.thread_id ? `, тема ${target.thread_id}` : ''}`);
  }

  // ---- отправка
  mentions(g, h) {
    const p = h.ping;
    if (!p || (Array.isArray(p) && !p.length)) return [];
    if (p === 'all') return Object.entries(g.members).map(([sid, m]) => `<a href="tg://user?id=${sid}">${esc(m.n)}</a>`);
    return p.map(x => {
      let uid = x.uid;
      if (!uid && x.username) { const e = Object.entries(g.members).find(([, m]) => (m.u || '').toLowerCase() === x.username.toLowerCase()); if (e) uid = +e[0]; }
      return uid ? `<a href="tg://user?id=${uid}">${esc(x.name)}</a>` : esc('@' + (x.username || x.name));
    });
  }
  async sendHoliday(g, h) {
    const tgt = g.congrats || { chat_id: g.id, thread_id: null }; let ok = false;
    const ments = this.mentions(g, h); const per = Math.max(1, +this.cfg.ping_per_message);
    const chunks = []; for (let i = 0; i < ments.length; i += per) chunks.push(ments.slice(i, i + per)); if (!chunks.length) chunks.push([]);
    try {
      for (let i = 0; i < chunks.length; i++) {
        const body = ((i === 0 ? esc(h.greeting) + '\n' : '') + chunks[i].join(' ')).trim();
        await this.send(tgt.chat_id, body, undefined, { thread: tgt.thread_id || undefined });
        if (i + 1 < chunks.length) await sleep(this.cfg.ping_delay_sec * 1000);
      }
      ok = true;
    } catch (e) { if (!(e instanceof TgApiError)) throw e; if (e.code === 403) { g.active = false; this.store.saveGroup(g.id); } }
    await sleep(1000);
    return ok;
  }
  due(g, now) {
    return this.catalog(g).filter(h => {
      if (!h.on) return false;
      const hd = (h.month === 2 && h.day === 29 && !isLeap(now.year)) ? 28 : h.day;
      return hd === now.day && h.month === now.month;
    });
  }
  async tick(g) {
    const gid = g.id; const now = this.now(gid);
    const dkey = `${now.year}-${pad(now.month)}-${pad(now.day)}`;
    const virtual = this.vclock.has(gid); const data = this.data(g);
    if (virtual && !this.vsent.has(gid)) this.vsent.set(gid, new Set());
    const done = virtual ? this.vsent.get(gid) : new Set(data.sent[dkey] || []);
    for (const h of this.due(g, now)) {
      const [hh, mm] = h.time.split(':').map(Number);
      if (now.hour * 60 + now.minute < hh * 60 + mm) continue;
      const key = virtual ? dkey + h.id : h.id;
      if (done.has(key)) continue;
      try { await this.sendHoliday(g, h); } catch (e) { if (e instanceof TgNetworkError) break; throw e; }
      if (virtual) done.add(key);
      else {
        (data.sent[dkey] = data.sent[dkey] || []).push(h.id);
        for (const k of Object.keys(data.sent).sort().slice(0, -5)) delete data.sent[k];
        this.store.saveGroup(gid);
      }
    }
  }
  onClockChange(g) { if (this.vclock.has(g.id)) this.vsent.set(g.id, new Set()); else this.vsent.delete(g.id); }
  async debug(sub, rest, ctx) {
    const g = ctx.g;
    if (sub !== 'holiday') return false;
    let hs;
    if (rest.toLowerCase() === 'all') hs = this.catalog(g);
    else if (rest) { try { hs = [this.find(g, rest)]; } catch (e) { if (e instanceof UserError) { await this.reply(ctx, `⚠️ ${esc(e.message)}`); return true; } throw e; } }
    else hs = this.due(g, this.now(g.id));
    let n = 0; for (const h of hs) if (await this.sendHoliday(g, h)) n++;
    await this.reply(ctx, `🧪 Отправлено поздравлений с праздниками: ${n} (куда: ${JSON.stringify(g.congrats || 'эта группа')})`);
    return true;
  }
}

module.exports = Holidays;
