'use strict';
// Функция «Дни рождения»: /birthdays ..., картинка, поздравления по расписанию.
const fs = require('fs');
const path = require('path');
const { Feature } = require('./index');
const { TgApiError, TgNetworkError } = require('../tg');
const bd = require('../birthdays');
const { esc } = require('../tables');
const { fmt, HELP_BIRTHDAYS } = require('../texts');
const { sleep, userName, newRid, UserError } = require('../util');

const SUB_PERM = { add: 'birthdays_add', del: 'birthdays_del', edit: 'birthdays_edit', image_set: 'birthdays_image_set', setself: 'birthdays_setself', setchat: 'birthdays_setchat' };

class Birthdays extends Feature {
  constructor(bot) {
    super(bot);
    this.name = 'birthdays'; this.title = 'Дни рождения (/birthdays)'; this.default = true;
    this.perms = { birthdays_add: false, birthdays_del: false, birthdays_edit: false, birthdays_image_set: false, birthdays_setself: true, birthdays_setchat: false };
    this.commands = ['birthdays']; this.debugHelp = ['<code>congrats [dd.mm|all]</code>'];
    this.vsent = new Map();   // виртуальные «уже поздравлено» для /debug time
    return this;
  }
  help() { return fmt(HELP_BIRTHDAYS, { bot: this.username, greet: esc(this.cfg.default_greeting) }); }
  async handle(cmd, ctx) { return this.cmdBirthdays(ctx); }

  async cmdBirthdays(ctx) {
    const g = ctx.g, user = ctx.user;
    const m = /^(\S+)\s*([\s\S]*)$/.exec(ctx.args);
    if (!m) return this.reply(ctx, this.help());
    const sub = m[1].toLowerCase(), rest = m[2];
    if (SUB_PERM[sub] && !await this.allowed(g, SUB_PERM[sub], user)) return this.deny(ctx);
    const today = this.now(g.id);
    const fn = { add: this.bdAdd, del: this.bdDel, edit: this.bdEdit, info: this.bdInfo, image_set: this.bdImageSet, setself: this.bdSetself, setchat: this.bdSetchat, nobd: this.bdNobd, missing: this.bdNobd }[sub];
    if (!fn) return this.reply(ctx, `Неизвестная подкоманда. Список: <code>/help@${this.username}</code>`);
    try { await fn.call(this, ctx, rest, today); }
    catch (e) { if (e instanceof UserError) return this.reply(ctx, `⚠️ ${esc(e.message)}`); throw e; }
  }
  async done(ctx, text) {
    try { await this.sendCard(ctx, text); }
    catch (e) { this.log.error('card: ' + (e && e.stack)); await this.reply(ctx, text); }
  }
  async sendCard(ctx, caption) {
    const g = ctx.g; const today = this.now(g.id); let bg = null;
    if (g.image) { const p = path.join(this.cfg.dataDir, 'groups', g.image); if (fs.existsSync(p)) bg = p; }
    const png = await bd.renderCard(g.birthdays, `Дни рождения — ${g.title || 'группа'}`, bg, today, this.fonts);
    await this.sendFile(ctx.chat, 'birthdays.png', png, 'image/png', { caption, photo: true, thread: ctx.thread, replyTo: ctx.m.message_id });
  }
  parseDateGreeting(rest, today) {
    const m = /^\s*(\S+)\s*([\s\S]*)$/.exec(rest);
    if (!m) throw new UserError('Укажите дату: dd.mm.yyyy или dd.mm');
    let d, mo, y;
    try { [d, mo, y] = bd.parseDate(m[1], new Date(Date.UTC(today.year, 0, 1))); } catch (e) { throw new UserError(e.message); }
    return [d, mo, y, bd.stripQuotes(m[2]) || null];
  }
  nickOf(t) { return t.username ? '@' + t.username : t.name; }
  async bdAdd(ctx, rest, today) {
    const g = ctx.g; let t; [t, rest] = this.takeTarget(ctx, rest);
    const [d, mo, y, gr] = this.parseDateGreeting(rest, today);
    if (bd.findRecord(g, t.uid, t.username)) throw new UserError(`Для ${this.nickOf(t)} уже есть запись — используйте edit.`);
    g.birthdays.push({ rid: newRid(), uid: t.uid, username: t.username, name: t.name, day: d, month: mo, year: y, greeting: gr });
    this.store.saveGroup(g.id);
    const note = t.uid ? '' : '\n⚠️ Этого пользователя бот ещё не видел — поздравлю обычным @упоминанием.';
    await this.done(ctx, `✅ Добавлено: ${esc(bd.displayNick(t))} — ${bd.fmtDate({ day: d, month: mo, year: y })}${note}`);
  }
  async bdDel(ctx, rest) {
    const g = ctx.g; const [t] = this.takeTarget(ctx, rest);
    const r = bd.findRecord(g, t.uid, t.username);
    if (!r) throw new UserError('Записи о дне рождения этого пользователя нет.');
    g.birthdays.splice(g.birthdays.indexOf(r), 1); this.store.saveGroup(g.id);
    await this.done(ctx, `🗑 Удалено: ${esc(bd.displayNick(r))}`);
  }
  async bdEdit(ctx, rest, today) {
    const g = ctx.g; let t; [t, rest] = this.takeTarget(ctx, rest);
    const [d, mo, y, gr] = this.parseDateGreeting(rest, today);
    const r = bd.findRecord(g, t.uid, t.username);
    if (!r) throw new UserError('Записи о дне рождения этого пользователя нет — используйте add.');
    Object.assign(r, { day: d, month: mo, year: y }); if (gr) r.greeting = gr;
    this.store.saveGroup(g.id);
    await this.done(ctx, `✏️ Изменено: ${esc(bd.displayNick(r))} — ${bd.fmtDate(r)}`);
  }
  async bdSetself(ctx, rest, today) {
    const g = ctx.g, u = ctx.user;
    const [d, mo, y, gr] = this.parseDateGreeting(rest, today);
    let r = bd.findRecord(g, u.id, u.username);
    if (!r) { r = { rid: newRid() }; g.birthdays.push(r); }
    Object.assign(r, { uid: u.id, username: u.username || null, name: userName(u), day: d, month: mo, year: y });
    if (gr || !('greeting' in r)) r.greeting = gr;
    this.store.saveGroup(g.id);
    await this.done(ctx, `🎂 Записал вашу дату: ${bd.fmtDate(r)}`);
  }
  async bdInfo(ctx, rest, today) {
    const g = ctx.g;
    if (!rest.trim()) return this.done(ctx, `🎂 Дни рождения: ${g.birthdays.length}`);
    const [t] = this.takeTarget(ctx, rest);
    const r = bd.findRecord(g, t.uid, t.username);
    if (!r) throw new UserError('Записи о дне рождения этого пользователя нет.');
    const na = bd.nextAge(r, today);
    await this.done(ctx, `🎂 <b>${esc(bd.displayNick(r))}</b>\nДата: ${bd.fmtDate(r)}${na ? ` (исполнится ${na})` : ''}\nПоздравление: ${esc(r.greeting || this.cfg.default_greeting)}`);
  }
  // участники, которых бот знает, но у которых нет дня рождения
  async bdNobd(ctx) {
    const g = ctx.g; const bots = String(this.username).toLowerCase();
    const list = Object.entries(g.members || {}).filter(([id, mem]) => !bd.findRecord(g, +id, mem.u) && String(mem.u || '').toLowerCase() !== bots)
      .map(([id, mem]) => (mem.u ? '@' + mem.u : esc(mem.n || id)));
    if (!list.length) return this.reply(ctx, '🎉 У всех известных боту участников день рождения записан.');
    const total = Object.keys(g.members || {}).length;
    await this.reply(ctx, `🎂❔ <b>Без дня рождения: ${list.length} из ${total}</b>\n${list.join(', ')}\n\nДобавить: <code>/birthdays@${this.username} add @user dd.mm.yyyy</code> или пусть человек напишет <code>setself dd.mm.yyyy</code>.\n<i>Бот знает только тех, кого видел в чате.</i>`);
  }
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
  }
  async bdSetchat(ctx, rest) {
    const g = ctx.g; const arg = rest.trim(); let target;
    if (arg) {
      if (!/^-?\d+$/.test(arg)) throw new UserError('Укажите числовой id чата или выполните команду в нужном чате/теме.');
      try { await this.api.call('getChat', { chat_id: parseInt(arg, 10) }); } catch (e) { if (e instanceof TgApiError) throw new UserError('Не вижу такой чат — добавьте туда бота.'); throw e; }
      target = { chat_id: parseInt(arg, 10), thread_id: null };
    } else target = { chat_id: ctx.chat, thread_id: ctx.thread === undefined ? null : ctx.thread };
    g.congrats = target; this.store.saveGroup(g.id);
    await this.done(ctx, `📍 Поздравления будут приходить сюда: чат <code>${target.chat_id}</code>${target.thread_id ? `, тема ${target.thread_id}` : ''}`);
  }

  async tick(g) {
    const gid = g.id;
    if (!g.birthdays.length) return;
    const now = this.now(gid);
    if (now.hour * 60 + now.minute < this.cfg.birthday_hour * 60 + this.cfg.birthday_minute) return;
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

  async debug(sub, rest, ctx) {
    const g = ctx.g;
    if (sub !== 'congrats') return false;
    const now = this.now(g.id); let recs;
    if (rest.toLowerCase() === 'all') recs = [...g.birthdays];
    else if (rest) {
      let d, mo; try { [d, mo] = bd.parseDate(rest, new Date(Date.UTC(now.year, 0, 1))); } catch (e) { await this.reply(ctx, `⚠️ ${esc(e.message)}`); return true; }
      recs = g.birthdays.filter(r => r.day === d && r.month === mo);
    } else recs = bd.dueOn(g.birthdays, now);
    const n = await this.sendCongrats(g, recs, now);
    await this.reply(ctx, `🧪 Отправлено поздравлений: ${n} (куда: ${JSON.stringify(g.congrats || 'эта группа')})`);
    return true;
  }
  onClockChange(g) { if (this.vclock.has(g.id)) this.vsent.set(g.id, new Set()); else this.vsent.delete(g.id); }
  onUserSeen(g, u) {
    // привязываем числовой id к записям, добавленным по одному @username
    for (const r of g.birthdays) if (!r.uid && u.username && (r.username || '').toLowerCase() === u.username.toLowerCase()) { r.uid = u.id; r.name = userName(u); }
  }

  async sendCongrats(g, recs, d) {
    const tgt = g.congrats || { chat_id: g.id, thread_id: null }; let sent = 0;
    for (const r of recs) {
      try { await this.send(tgt.chat_id, bd.renderGreeting(r, d, this.cfg), undefined, { thread: tgt.thread_id || undefined }); sent++; }
      catch (e) { if (!(e instanceof TgApiError)) throw e; this.log.warn(`Поздравление не отправлено (${g.id}): ${e.message}`); }
      await sleep(1000);
    }
    return sent;
  }
  async sendOne(g, r, d) {
    const tgt = g.congrats || { chat_id: g.id, thread_id: null };
    try { await this.send(tgt.chat_id, bd.renderGreeting(r, d, this.cfg), undefined, { thread: tgt.thread_id || undefined }); }
    catch (e) {
      if (!(e instanceof TgApiError)) throw e;
      this.log.warn(`Поздравление ${g.id} не отправлено: ${e.message}`);
      if (e.code === 403) { g.active = false; this.store.saveGroup(g.id); }
    }
    await sleep(1000);
  }
}

module.exports = Birthdays;
