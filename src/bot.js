'use strict';
// Бот: личные сообщения (счётчик артефактов, админка). Группы — в groups.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { TelegramAPI, TgApiError, TgNetworkError } = require('./tg');
const { Store } = require('./store');
const T = require('./tables');
const { ModelRunner, ModelError } = require('./models');
const { DEV_TEXT, EDIT_HELP, fmt } = require('./texts');
const { loadFeatures } = require('./features');
const { installBundle } = require('./providers');
const { GitSync } = require('./gitsync');
const { Secrets } = require('./secrets');
const { DataService } = require('./datasvc');
const groups = require('./groups');

const esc = T.esc;
const ADMIN_TTL = 1800 * 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rid = n => crypto.randomBytes(n).toString('hex').slice(0, n);
const kb = (...rows) => ({ inline_keyboard: rows.map(r => r.map(([text, callback_data]) => ({ text, callback_data }))) });
const rmrf = p => { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} };
const log = {
  _p: (l, a) => console.log(`${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${l} ${a.join(' ')}`),
  info: (...a) => log._p('INFO', a), warn: (...a) => log._p('WARNING', a), error: (...a) => log._p('ERROR', a),
};

class Bot {
  constructor(cfg, api) {
    this.cfg = cfg;
    this.api = api || new TelegramAPI(cfg.token, cfg.proxy, cfg.api_base);
    this.store = new Store(cfg.dataDir);
    this.cat = new T.Catalog(cfg);
    this.parserOn = !!cfg.artifact_parser_enabled;
    this.runner = this.parserOn ? new ModelRunner(cfg, this.store) : null;
    this.state = new Map(); this.admins = new Map();
    this.vclock = new Map(); this.creators = new Map();
    this.tmp = path.join(cfg.dataDir, 'tmp'); this.fonts = cfg.path('assets/fonts');
    this.queues = new Map(); this.username = cfg.bot_username; this.stopped = false; this.log = log;
    this.secrets = new Secrets(cfg.dataRoot); this.gitsync = new GitSync(this);
    this.tokenWait = new Map();     // uid -> { gid, repoId, until }: ждём токен git в личке
    this.inputWait = new Map();     // 'chat:uid' -> { fn, until }: ждём следующее сообщение пользователя в группе (мастера)
    installBundle(this); this.data = new DataService(this);
    this.features = loadFeatures(this);
    this.featureByName = new Map(this.features.map(f => [f.name, f]));
    this.featureByCmd = new Map(this.features.flatMap(f => f.commands.map(c => [c, f])));
    this.tz = cfg.timezone;
    try { new Intl.DateTimeFormat('en-US', { timeZone: this.tz }); }
    catch { this.tz = null; log.warn(`Часовой пояс ${cfg.timezone} недоступен, использую UTC${cfg.utc_offset_minutes >= 0 ? '+' : ''}${cfg.utc_offset_minutes} мин`); }
  }

  // ---------------------------------------------------------------- API
  // Telegram не принимает сообщения длиннее 4096 символов: длинный текст режем по строкам (теги в строках сбалансированы), кнопки — на последнем куске
  splitText(text, max = 3900) {
    if (text.length <= max) return [text];
    const out = []; let cur = '';
    for (let line of text.split('\n')) {
      while (line.length > max) { if (cur) { out.push(cur); cur = ''; } out.push(line.slice(0, max)); line = line.slice(max); }
      if (cur.length + line.length + 1 > max) { out.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
    }
    if (cur) out.push(cur); return out;
  }
  async send(chat, text, markup, opts = {}) {
    const parts = this.splitText(String(text));
    if (parts.length === 1) return this.send1(chat, text, markup, opts);
    let r = null;
    for (let i = 0; i < parts.length; i++) r = await this.send1(chat, parts[i], i === parts.length - 1 ? markup : undefined, i === 0 ? opts : { ...opts, replyTo: undefined });
    return r;
  }
  async send1(chat, text, markup, { thread, replyTo, silentFail } = {}) {
    const p = { chat_id: chat, text, parse_mode: 'HTML', reply_markup: markup, message_thread_id: thread, disable_web_page_preview: true };
    if (replyTo) p.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
    try { return await this.api.call('sendMessage', p); }
    catch (e) { if (silentFail && e instanceof TgApiError) { log.warn('sendMessage:', e.message); return null; } throw e; }
  }
  async edit(chat, mid, text, markup) {
    const parts = this.splitText(String(text));
    if (parts.length > 1) { await this.edit1(chat, mid, parts[0], undefined); let r = null; for (let i = 1; i < parts.length; i++) r = await this.send1(chat, parts[i], i === parts.length - 1 ? markup : undefined, { silentFail: true }); return r; }
    return this.edit1(chat, mid, text, markup);
  }
  async edit1(chat, mid, text, markup) {
    try { return await this.api.call('editMessageText', { chat_id: chat, message_id: mid, text, parse_mode: 'HTML', reply_markup: markup, disable_web_page_preview: true }); }
    catch (e) { if (e instanceof TgApiError) { if (e.description.includes('not modified')) return null; return this.send(chat, text, markup); } throw e; }
  }
  screen(chat, mid, text, markup) { return mid ? this.edit(chat, mid, text, markup) : this.send(chat, text, markup); }
  async sendFile(chat, name, data, mime, { caption, photo, thread, replyTo } = {}) {
    const [field, method] = photo ? ['photo', 'sendPhoto'] : ['document', 'sendDocument'];
    const p = { chat_id: chat, caption, parse_mode: 'HTML', message_thread_id: thread };
    if (replyTo) p.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
    try { return await this.api.call(method, p, { files: { [field]: [name, data, mime] }, timeout: 120 }); }
    catch (e) { if (photo && e instanceof TgApiError) return this.api.call('sendDocument', p, { files: { document: [name, data, mime] }, timeout: 120 }); throw e; }
  }
  async safeDelete(chat, msg) { try { if (msg) await this.api.call('deleteMessage', { chat_id: chat, message_id: msg.message_id }, { retries: 0 }); } catch {} }
  isDev(user) { return this.cfg.developer_usernames.some(u => u.toLowerCase() === (user.username || '').toLowerCase()); }

  // ---------------------------------------------------------------- время
  _parts(date) {
    if (this.tz) {
      const f = new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
      const o = Object.fromEntries(f.formatToParts(date).map(p => [p.type, p.value]));
      return { year: +o.year, month: +o.month, day: +o.day, hour: +o.hour, minute: +o.minute };
    }
    const d = new Date(date.getTime() + this.cfg.utc_offset_minutes * 60000);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
  }
  now(gid) { return this._parts(new Date(Date.now() + (this.vclock.get(gid) || 0))); }
  localToEpoch(y, mo, d, h, mi) {
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    const off = t => { const p = this._parts(new Date(t)); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t; };
    return guess - off(guess - off(guess));
  }

  // ---------------------------------------------------------------- цикл
  async run() {
    const me = await this.api.call('getMe');
    this.username = me.username || this.username;
    log.info(`Бот @${this.username} запущен`);
    if (this.parserOn) { rmrf(this.tmp); fs.mkdirSync(this.tmp, { recursive: true }); this.checkParser(); }
    else log.info('Раздел «Счетчик артефактов» отключён (artifact_parser_enabled=false): модели и их зависимости не нужны');
    this.schedulerLoop();
    let offset, backoff = 1;
    while (!this.stopped) {
      let ups;
      try {
        ups = await this.api.call('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query', 'my_chat_member', 'chat_member'] }, { timeout: 45, retries: 0 });
        backoff = 1;
      } catch (e) {
        if (!(e instanceof TgNetworkError || e instanceof TgApiError)) throw e;
        log.warn(`getUpdates: ${e.message} (повтор через ${backoff}с)`);
        await sleep(backoff * 1000); backoff = Math.min(backoff * 2, 30); continue;
      }
      for (const u of ups) { offset = u.update_id + 1; this.submit(this.routeKey(u), () => this.handleUpdate(u)); }
    }
  }
  // обновления одного чата — строго по порядку, разных чатов — параллельно
  submit(key, fn) {
    const q = this.queues.get(key);
    if (q) { q.push(fn); return; }
    this.queues.set(key, [fn]); this.drain(key);
  }
  async drain(key) {
    const q = this.queues.get(key);
    while (q.length) {
      const fn = q.shift();
      try { await fn(); } catch (e) { log.error('Ошибка в обработчике:\n' + (e && e.stack || e)); }
    }
    this.queues.delete(key);
  }
  routeKey(u) {
    const m = u.message || (u.callback_query || {}).message || u.my_chat_member || u.chat_member;
    const chat = ((m || {}).chat || {}).id || 0;
    return `${/^\/ping\b/.test((u.message || {}).text || '') ? 'p' : 'c'}:${chat}`;
  }
  async handleUpdate(u) {
    if (u.callback_query) return this.onCallback(u.callback_query);
    if (u.my_chat_member) return this.onMyMember(u.my_chat_member);
    if (u.chat_member) return this.onChatMember(u.chat_member);
    const m = u.message; if (!m) return;
    try { return await (m.chat.type === 'private' ? this.onPrivate(m) : this.onGroup(m)); }
    catch (e) {
      log.error('Ошибка в обработчике:\n' + (e && e.stack || e));
      await this.send(m.chat.id, '⚠️ Что-то пошло не так, попробуйте ещё раз.', undefined, { silentFail: true, thread: m.is_topic_message ? m.message_thread_id : undefined }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- личка
  // Предупреждает (не падает), если раздел включён, а модели/зависимости не готовы
  checkParser() {
    const problems = [];
    for (const [name, mc] of Object.entries(this.cfg.models)) if (!fs.existsSync(this.cfg.path(mc.script))) problems.push(`нет скрипта модели ${name}: ${this.cfg.path(mc.script)}`);
    const py = this.runner.python();
    try {
      const r = spawnSync(py, ['-c', 'import cv2, numpy, PIL, pytesseract'], { timeout: 120000 });
      if (r.error) problems.push(`не удалось запустить Python для моделей (${r.error.message})`);
      else if (r.status !== 0) problems.push(`в Python для моделей не хватает пакетов (${String(r.stderr).trim().split('\n').pop() || '?'})`);
    } catch (e) { problems.push(`не удалось запустить Python для моделей (${e.message})`); }
    const tess = this.cfg.tesseract_cmd || 'tesseract';
    let ok = false; try { ok = spawnSync(tess, ['--version']).status === 0; } catch {}
    if (!ok) problems.push('не найден tesseract-ocr (укажите tesseract_cmd)');
    for (const p of problems) log.warn('Парсер артефактов: ' + p);
    if (problems.length) log.warn('Установите зависимости (requirements-parser.txt) или отключите раздел: "artifact_parser_enabled": false');
  }

  mainMenu(chat, mid) {
    const rows = this.parserOn ? [[['🧮 Счетчик артефактов', 'm:counter']]] : [];
    rows.push([['❓ Помощь при добавлении в группу', 'm:help']], [['🔐 Администрирование', 'm:admin']], [['👨‍💻 Разработчик', 'm:dev']]);
    return this.screen(chat, mid, '👋 <b>Привет!</b> Выберите функцию:', kb(...rows));
  }
  counterMenu(uid, chat, mid) {
    const u = this.store.user(uid);
    return this.screen(chat, mid,
      `🧮 <b>Счетчик артефактов</b>\n\nМодель: <b>${esc(u.model || 'не выбрана')}</b>\nDebug: <b>${u.debug ? 'вкл' : 'выкл'}</b>\nТаблиц: ${u.tables.length}/${this.cfg.max_tables_per_user}`,
      kb([[`🐞 Debug: ${u.debug ? 'вкл ✅' : 'выкл ⬜'}`, 'c:debug']], [[`🤖 Выбор модели (${u.model || 'не выбрана'})`, 'c:model']],
         [['➕ Создать новую таблицу', 'c:new']], [['📂 Мои таблицы', 'c:tables']], [['⬅️ Назад', 'm:main']]));
  }
  resetState(uid) { const st = this.state.get(uid); this.state.delete(uid); if (st && st.dir) rmrf(st.dir); }

  async onPrivate(m) {
    const uid = m.from.id, chat = m.chat.id; const text = (m.text || '').trim();
    if (text.startsWith('/')) {
      const cmd = text.split(/\s+/)[0].slice(1).split('@')[0].toLowerCase();
      if (cmd === 'start' || cmd === 'menu') { this.resetState(uid); return this.mainMenu(chat); }
      if (cmd === 'cancel') { this.resetState(uid); this.tokenWait.delete(uid); return this.send(chat, 'Отменено.', kb([['🏠 Меню', 'm:main']])); }
    }
    if (this.tokenWait.has(uid) && !text.startsWith('/')) { const r = await this.data.takeToken(m.from, chat, m, text); if (r) return this.send(chat, r); }
    const st = this.state.get(uid);
    if (!st) return this.send(chat, 'Нажмите /start, чтобы открыть меню.');
    const mode = st.mode;
    if (st.pending && text && !text.startsWith('/')) return this.pendingText(uid, chat, st, text);
    if (mode === 'pending') return this.send(chat, 'Пришлите строку для неполного артефакта или нажмите «Пропустить».');
    if (mode === 'admin_pw') {
      try { await this.api.call('deleteMessage', { chat_id: chat, message_id: m.message_id }); } catch {}
      this.state.delete(uid);
      if (text === this.cfg.admin_password) { this.admins.set(uid, Date.now() + ADMIN_TTL); return this.adminMenu(chat); }
      return this.send(chat, '❌ Неверный пароль.', kb([['🏠 Меню', 'm:main']]));
    }
    if (mode === 'new_name') {
      if (!text || [...text].length > 40) return this.send(chat, 'Название должно быть от 1 до 40 символов. Введите ещё раз:');
      st.name = text; st.mode = 'new_fmt';
      return this.send(chat, 'Выберите формат таблицы:', kb([['📋 Таблица', 'c:fmt:table'], ['📝 Список', 'c:fmt:list'], ['📄 CSV', 'c:fmt:csv']], [['✖️ Отмена', 'c:cancel']]));
    }
    if (mode === 'new_upload' || mode === 'edit') {
      if (m.photo || ((m.document || {}).mime_type || '').startsWith('image/')) return this.takeScreenshot(uid, chat, m, st);
      if (mode === 'edit' && text) return this.editText(uid, chat, st, text);
      if (mode === 'new_upload') return this.send(chat, 'Пришлите скриншоты (лучше файлом — без сжатия) или нажмите «Завершить».');
    }
  }

  async onCallback(cq) {
    const uid = cq.from.id, chat = cq.message.chat.id, mid = cq.message.message_id;
    if (cq.message.chat.type !== 'private') return this.groupCallback(cq);
    let alert;
    try { alert = await this.dispatchCb(uid, chat, mid, cq.data || ''); }
    catch (e) { log.error(`callback ${cq.data}: ${e && e.stack}`); alert = 'Внутренняя ошибка'; }
    const ans = { callback_query_id: cq.id };
    if (typeof alert === 'string') { ans.text = alert; ans.show_alert = true; }
    try { await this.api.call('answerCallbackQuery', ans, { retries: 0 }); } catch {}
  }

  async dispatchCb(uid, chat, mid, d) {
    const p = d.split(':'); const u = this.store.user(uid);
    if (!this.parserOn && (['c', 't', 'e', 'p'].includes(p[0]) || d === 'm:counter' || (p[0] === 'a' && ['harv', 'tog', 'on', 'off'].includes(p[1])))) return 'Раздел «Счетчик артефактов» отключён.';
    if (d === 'm:main') { this.resetState(uid); return this.mainMenu(chat, mid); }
    if (d === 'm:counter') { this.resetState(uid); return this.counterMenu(uid, chat, mid); }
    if (d === 'm:help') return this.screen(chat, mid, this.groupHelp(), kb([['⬅️ Назад', 'm:main']]));
    if (d === 'm:dev') { const l = this.cfg.developer_links; return this.screen(chat, mid, fmt(DEV_TEXT, { github: esc(l.github), telegram: esc(l.telegram), discord: esc(l.discord) }), kb([['⬅️ Назад', 'm:main']])); }
    if (d === 'm:admin') {
      this.resetState(uid);
      if (this.isAdmin(uid)) return this.adminMenu(chat, mid);
      this.state.set(uid, { mode: 'admin_pw' });
      return this.screen(chat, mid, '🔐 Введите пароль администратора:', kb([['✖️ Отмена', 'm:main']]));
    }
    if (d === 'c:debug') { u.debug = !u.debug; this.store.saveUser(uid); return this.counterMenu(uid, chat, mid); }
    if (d === 'c:model') {
      const rows = this.runner.names().map(n => [[`${u.model === n ? '✅ ' : ''}${n}`, 'c:setmodel:' + n]]).flat(0).map(r => r);
      return this.screen(chat, mid, '🤖 Выберите модель распознавания (автоматически она не выбирается):', kb(...rows, [['⬅️ Назад', 'm:counter']]));
    }
    if (p[0] === 'c' && p[1] === 'setmodel') { if (this.runner.names().includes(p[2])) { u.model = p[2]; this.store.saveUser(uid); } return this.counterMenu(uid, chat, mid); }
    if (d === 'c:new') {
      if (u.tables.length >= this.cfg.max_tables_per_user) return `Лимит: ${this.cfg.max_tables_per_user} таблицы на пользователя. Удалите одну из существующих.`;
      if (!u.model) return 'Сначала выберите модель (ap-v1 или ap-v2).';
      this.resetState(uid); this.state.set(uid, { mode: 'new_name' });
      return this.screen(chat, mid, 'Введите название новой таблицы:', kb([['✖️ Отмена', 'c:cancel']]));
    }
    if (d === 'c:cancel') { this.resetState(uid); return this.counterMenu(uid, chat, mid); }
    if (p[0] === 'c' && p[1] === 'fmt') {
      const st = this.state.get(uid);
      if (!st || st.mode !== 'new_fmt') return this.expired(chat, mid);
      Object.assign(st, { fmt: p[2], mode: 'new_upload', files: [], dir: path.join(this.tmp, `${uid}-${rid(6)}`) });
      fs.mkdirSync(st.dir, { recursive: true });
      return this.screen(chat, mid, 'Пришлите скриншоты (лучше <b>файлами</b>, без сжатия). Когда закончите — «Завершить».', kb([['✅ Завершить', 'c:done']], [['✖️ Отмена', 'c:cancel']]));
    }
    if (d === 'c:done') { const st = this.state.get(uid); if (!st || st.mode !== 'new_upload') return this.expired(chat, mid); return this.finishNew(uid, chat, st); }
    if (d === 'c:tables') {
      if (!u.tables.length) return this.screen(chat, mid, 'У вас пока нет таблиц.', kb([['⬅️ Назад', 'm:counter']]));
      const rows = u.tables.map(t => [[`${t.name} (${t.format}, ${t.items.reduce((a, i) => a + i.count, 0)} шт.)`, 't:open:' + t.id]]).flat(0);
      return this.screen(chat, mid, '📂 Ваши таблицы:', kb(...rows, [['⬅️ Назад', 'm:counter']]));
    }
    if (p[0] === 't') {
      const t = u.tables.find(x => x.id === p[2]); if (!t) return 'Таблица не найдена';
      if (p[1] === 'open') { this.resetState(uid); return this.showTable(chat, t); }
      if (p[1] === 'edit') { this.resetState(uid); return this.enterEdit(uid, chat, t); }
      if (p[1] === 'csv') { await this.sendFile(chat, `${t.name.replace(/[^\p{L}\p{N}_.-]+/gu, '_')}.csv`, Buffer.from(T.toCsvText(t.items, this.cat), 'utf8'), 'text/csv'); return; }
      if (p[1] === 'del') return this.screen(chat, mid, `Удалить таблицу «${esc(t.name)}»?`, kb([['🗑 Да, удалить', 't:delyes:' + t.id], ['Отмена', 't:open:' + t.id]]));
      if (p[1] === 'delyes') { u.tables.splice(u.tables.indexOf(t), 1); this.store.saveUser(uid); return this.counterMenu(uid, chat, mid); }
    }
    if (p[0] === 'p') {
      const st = this.state.get(uid); if (!st || !st.pending) return this.expired(chat, mid);
      const t = this.currentTable(uid, st); if (!t) return this.expired(chat, mid);
      if (p[1] === 'all') st.pending = [st.pending[0]];
      return this.nextPending(uid, chat, st, t);
    }
    if (p[0] === 'e') {
      const st = this.state.get(uid); if (!st || st.mode !== 'edit') return this.expired(chat, mid);
      const t = this.currentTable(uid, st); if (!t) return this.expired(chat, mid);
      if (p[1] === 'exit') { this.resetState(uid); return this.showTable(chat, t); }
      if (p[1] === 'mode') { st.sign = -st.sign; return this.edit(chat, mid, this.editHelp(t, st), this.editKb(st)); }
      if (p[1] === 'apply') return this.applyEditShots(uid, chat, st, t);
    }
    if (p[0] === 'a') {
      if (!this.isAdmin(uid)) return 'Нужен пароль администратора';
      if (!this.state.has(uid)) this.state.set(uid, { mode: 'admin' });
      const stt = this.state.get(uid); if (!stt.sel) stt.sel = new Set(); const sel = stt.sel;
      if (p[1] === 'menu') return this.adminMenu(chat, mid);
      if (p[1] === 'harv') return this.harvestScreen(chat, mid, sel);
      if (p[1] === 'tog') {
        if (!this.runner.supportsHarvest(p[2])) return `У модели ${p[2]} нет режима harvest`;
        sel.has(p[2]) ? sel.delete(p[2]) : sel.add(p[2]); return this.harvestScreen(chat, mid, sel);
      }
      if (p[1] === 'on' || p[1] === 'off') {
        if (!sel.size) return 'Отметьте хотя бы одну модель';
        const s = this.store.settings(); s.harvest = s.harvest || {};
        for (const n of sel) s.harvest[n] = p[1] === 'on';
        this.store.saveSettings(); sel.clear(); return this.harvestScreen(chat, mid, sel);
      }
      if (p[1] === 'groups') {
        const ids = this.store.groupIds().filter(g => this.store.group(g).active);
        const lines = ids.map(g => { const gg = this.store.group(g); return `• ${esc(gg.title || '?')}${gg.username ? ' @' + esc(gg.username) : ''} <code>${g}</code>`; });
        return this.screen(chat, mid, `👥 <b>Активные группы</b> (${ids.length})\n\n${lines.join('\n') || 'Бот пока не состоит ни в одной группе.'}`, kb([['⬅️ Назад', 'a:menu']]));
      }
      if (p[1] === 'exit') { this.admins.delete(uid); this.state.delete(uid); return this.mainMenu(chat, mid); }
    }
  }
  expired(chat, mid) { return this.screen(chat, mid, 'Сессия сброшена (например, после перезапуска бота).', kb([['🏠 Меню', 'm:main']])); }
  isAdmin(uid) { return (this.admins.get(uid) || 0) > Date.now(); }
  adminMenu(chat, mid) {
    const rows = this.parserOn ? [[['🌾 Харвест иконок', 'a:harv']]] : [];
    return this.screen(chat, mid, '🔐 <b>Администрирование</b>', kb(...rows, [['👥 Активные группы', 'a:groups']], [['🚪 Выйти из админки', 'a:exit'], ['⬅️ Меню', 'm:main']]));
  }
  harvestScreen(chat, mid, sel) {
    const cur = this.store.settings().harvest || {}; const rows = [], lines = [];
    for (const n of this.runner.names()) {
      const sup = this.runner.supportsHarvest(n);
      lines.push(`${cur[n] ? '🟢' : '⚪'} ${n} — ${sup ? (cur[n] ? 'включён' : 'выключен') : 'не поддерживается моделью'}`);
      rows.push([[`${sel.has(n) ? '☑️' : '☐'} ${n}`, 'a:tog:' + n]]);
    }
    return this.screen(chat, mid, `🌾 <b>Харвест</b> (сохранение неопознанных иконок модулей) — действует для ВСЕХ пользователей.\n\n${lines.join('\n')}\n\nОтметьте модели и примените:`,
      kb(...rows.flat(0), [['✅ Включить для отмеченных', 'a:on'], ['⛔ Выключить для отмеченных', 'a:off']], [['⬅️ Назад', 'a:menu']]));
  }

  // ---------------------------------------------------------------- таблицы
  async showTable(chat, t, editSt) {
    const parts = T.renderTable(t.name, t.format, t.items, this.cat);
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1; let markup;
      if (last && !editSt) markup = kb([['✏️ Редактировать', 't:edit:' + t.id], ['📎 CSV-файл', 't:csv:' + t.id]], [['🗑 Удалить', 't:del:' + t.id], ['⬅️ К таблицам', 'c:tables']]);
      else if (last) markup = this.editKb(editSt);
      await this.send(chat, parts[i], markup);
    }
  }
  async enterEdit(uid, chat, t) {
    const st = { mode: 'edit', tid: t.id, sign: 1, files: [], dir: path.join(this.tmp, `${uid}-${rid(6)}`) };
    fs.mkdirSync(st.dir, { recursive: true }); this.state.set(uid, st);
    for (const ptxt of T.renderTable(t.name, t.format, t.items, this.cat)) await this.send(chat, ptxt);
    await this.send(chat, this.editHelp(t, st), this.editKb(st));
  }
  editHelp(t, st) {
    return fmt(EDIT_HELP, {
      name: esc(t.name), colors: this.cat.types.map(x => `${x.emoji}=${x.name}`).join(' '),
      modules: this.cat.types.map(x => `${x.emoji}: ${x.modules.map((m, i) => `${i + 1} ${m}`).join(', ')}`).join('; '),
      mode: st.sign > 0 ? '➕ добавлять' : '➖ убавлять', verb: st.sign > 0 ? 'добавлено' : 'убрано' });
  }
  editKb(st) {
    return kb([[`Скриншоты: ${st.sign > 0 ? '➕ добавлять' : '➖ убавлять'} (сменить)`, 'e:mode']], [[`✅ Применить скриншоты (${(st.files || []).length})`, 'e:apply']], [['🚪 Выйти из режима редактирования', 'e:exit']]);
  }
  currentTable(uid, st) { return this.store.user(uid).tables.find(x => x.id === st.tid); }
  async editText(uid, chat, st, text) {
    const t = this.currentTable(uid, st); if (!t) return this.expired(chat);
    const [report, changed] = T.applyOps(t.items, T.parseEditText(text, this.cat), this.cat);
    if (changed) this.store.saveUser(uid);
    await this.send(chat, report.join('\n') || 'Ничего не распознано.');
    await this.showTable(chat, t, st);
  }
  async takeScreenshot(uid, chat, m, st) {
    if (st.files.length >= this.cfg.max_screenshots_per_batch) return this.send(chat, `Достигнут лимит: ${this.cfg.max_screenshots_per_batch} скриншотов за раз.`);
    let fid, ext = '.jpg';
    if (m.photo) fid = m.photo[m.photo.length - 1].file_id;
    else { fid = m.document.file_id; ext = path.extname(m.document.file_name || 'x.png').toLowerCase() || '.png'; if (!['.png', '.jpg', '.jpeg', '.webp', '.bmp'].includes(ext)) ext = '.png'; }
    const info = await this.api.call('getFile', { file_id: fid });
    const data = await this.api.download(info.file_path);
    const name = String(st.files.length + 1).padStart(3, '0') + ext;
    fs.writeFileSync(path.join(st.dir, name), data); st.files.push(name);
    const n = st.files.length;
    if (st.mode === 'new_upload') return this.send(chat, `📥 Принято: ${n}. Ещё или «Завершить».`, kb([['✅ Завершить', 'c:done']], [['✖️ Отмена', 'c:cancel']]));
    return this.send(chat, `📥 Принято: ${n}. Нажмите «Применить скриншоты», когда все загружены.`, this.editKb(st));
  }

  async processShots(uid, chat, st) {
    const u = this.store.user(uid);
    const work = path.join(path.dirname(st.dir), `job-${rid(6)}`); fs.mkdirSync(work, { recursive: true });
    try {
      const [csvPath, dbg] = await this.runner.run(u.model, st.dir, work, u.debug);
      const res = T.itemsFromModelCsv(csvPath, this.cat);
      for (const inc of res[1]) { // скрин держим в памяти, чтобы показать при дополнении
        try { inc.data = fs.readFileSync(path.join(st.dir, inc.file)); } catch { inc.data = null; }
      }
      for (const f of dbg) {
        const png = f.endsWith('.png');
        await this.sendFile(chat, path.basename(f), fs.readFileSync(f), png ? 'image/png' : 'text/plain', { caption: '🐞 debug', photo: png });
      }
      return res;
    } finally { rmrf(work); }
  }
  resultReport(items, incomplete, warns) {
    const lines = [`Найдено артефактов: <b>${items.reduce((a, i) => a + i.count, 0)}</b>`];
    if (incomplete.length) { lines.push(`\n✍️ Неполных: ${incomplete.length} — ниже предложу дополнить.`); lines.push(...incomplete.slice(0, 15).map(i => `  • ${esc(i.file)} — ${esc(i.reason)}`)); }
    if (warns.length) { lines.push('\n⚠️ Проверьте вручную:'); lines.push(...warns.slice(0, 15).map(([f, w]) => `  • ${esc(f)} — ${esc(w)}`)); }
    return lines.join('\n');
  }

  // ---- дополнение неполных артефактов
  pendingKb(st) { return kb([['⏭ Пропустить', 'p:skip'], [`⏭ Пропустить все (${st.pending.length})`, 'p:all']]); }
  async promptPending(chat, st) {
    const inc = st.pending[0]; const total = st.pending_total || st.pending.length;
    const known = [];
    if (inc.type) known.push(`${this.cat.typeEmoji(inc.type)} ${inc.type}`);
    known.push(`ур. ${inc.level || '?'}`); known.push(`${inc.percent || '?'}%`);
    if (inc.has_quantum) known.push(`улучшение ${inc.tone ? this.cat.toneEmoji.get(inc.tone) : '?'}`);
    const text = `✍️ <b>Неполный артефакт</b> (${total - st.pending.length + 1}/${total})\nФайл: ${esc(inc.file)} · ${esc(inc.reason)}\nРаспознано: ${esc(known.join(' · '))}\n\n` +
      `Чтобы ${st.psign < 0 ? 'убрать из таблицы' : 'добавить в таблицу'}, пришлите строку: <code>Ур Цвет Процент [Кол-во] [Тон Модуль]</code>\n` +
      'например <code>7 🔴 120 1</code> или <code>7 🟣 120 1 ⚪ 2</code>. Или пропустите.';
    const markup = this.pendingKb(st);
    if (inc.data) {
      try { await this.api.call('sendPhoto', { chat_id: chat, caption: text, parse_mode: 'HTML', reply_markup: markup }, { files: { photo: [inc.file, inc.data, 'image/png'] }, timeout: 120 }); return; }
      catch (e) { if (!(e instanceof TgApiError || e instanceof TgNetworkError)) throw e; }
    }
    await this.send(chat, text, markup);
  }
  startPending(chat, st, incomplete, sign) {
    st.pending = [...incomplete]; st.pending_total = incomplete.length; st.psign = sign;
    return this.promptPending(chat, st);
  }
  async nextPending(uid, chat, st, t) {
    st.pending.shift();
    if (st.pending.length) return this.promptPending(chat, st);
    delete st.pending;
    if (st.mode === 'pending') { this.resetState(uid); await this.send(chat, '✅ Готово.'); await this.showTable(chat, t); }
    else { await this.send(chat, '✅ Все неполные артефакты обработаны.'); await this.showTable(chat, t, st); }
  }
  async pendingText(uid, chat, st, text) {
    const t = this.currentTable(uid, st); if (!t) return this.expired(chat);
    let it;
    try { it = T.parseAdd(text.trim().replace(/^[+\-−–\s]+/, ''), this.cat); }
    catch (e) { return this.send(chat, `⚠️ ${esc(e.message)}\nПример: <code>7 🔴 120 1</code>`, this.pendingKb(st)); }
    let msg;
    if (st.psign > 0) { T.mergeItem(t.items, { ...it }); msg = `➕ ${T.describe(it, this.cat)} ×${it.count}`; }
    else {
      const ex = t.items.find(e => T.itemKey(e) === T.itemKey(it));
      if (ex) { const take = Math.min(ex.count, it.count); ex.count -= take; const kept = t.items.filter(i => i.count > 0); t.items.length = 0; t.items.push(...kept); msg = `➖ ${T.describe(it, this.cat)} −${take}`; }
      else msg = `⚠️ В таблице нет: ${T.describe(it, this.cat)}`;
    }
    this.store.saveUser(uid);
    await this.send(chat, msg);
    await this.nextPending(uid, chat, st, t);
  }

  async finishNew(uid, chat, st) {
    const u = this.store.user(uid);
    if (!st.files.length) return 'Сначала пришлите хотя бы один скриншот.';
    if (u.tables.length >= this.cfg.max_tables_per_user) return 'Лимит таблиц исчерпан.';
    const wait = await this.send(chat, `⏳ Распознаю ${st.files.length} скриншот(ов) моделью ${u.model}…`);
    let res;
    try { res = await this.processShots(uid, chat, st); }
    catch (e) {
      if (!(e instanceof ModelError)) throw e;
      await this.send(chat, `❌ ${esc(e.message.slice(0, 900))}\n\nФайлы сохранены — можно нажать «Завершить» ещё раз или отменить.`, kb([['✅ Завершить', 'c:done']], [['✖️ Отмена', 'c:cancel']]));
      return;
    } finally { await this.safeDelete(chat, wait); }
    const [items, skipped, warns] = res;
    const t = { id: rid(8), name: st.name, format: st.fmt, model: u.model, items, created: Math.floor(Date.now() / 1000) };
    u.tables.push(t); this.store.saveUser(uid);
    this.resetState(uid);
    await this.send(chat, this.resultReport(items, skipped, warns));
    await this.showTable(chat, t);
    if (skipped.length) { const nst = { mode: 'pending', tid: t.id }; this.state.set(uid, nst); await this.startPending(chat, nst, skipped, 1); }
  }
  async applyEditShots(uid, chat, st, t) {
    const u = this.store.user(uid);
    if (!u.model) return 'Сначала выберите модель в меню счётчика.';
    if (!st.files.length) return 'Нет загруженных скриншотов.';
    const wait = await this.send(chat, `⏳ Распознаю ${st.files.length} скриншот(ов)…`);
    let res;
    try { res = await this.processShots(uid, chat, st); }
    catch (e) { if (!(e instanceof ModelError)) throw e; await this.send(chat, `❌ ${esc(e.message.slice(0, 900))}`, this.editKb(st)); return; }
    finally { await this.safeDelete(chat, wait); }
    const [items, skipped, warns] = res; const sign = st.sign; let removed = 0;
    for (const it of items) {
      if (sign > 0) T.mergeItem(t.items, { ...it });
      else {
        const ex = t.items.find(e => T.itemKey(e) === T.itemKey(it));
        if (ex) { const take = Math.min(ex.count, it.count); ex.count -= take; removed += take; if (take < it.count) warns.push(['-', `в таблице было меньше, чем на скрине: ${T.describe(it, this.cat)}`]); }
        else warns.push(['-', `нет в таблице: ${T.describe(it, this.cat)}`]);
      }
    }
    const kept = t.items.filter(i => i.count > 0); t.items.length = 0; t.items.push(...kept);
    this.store.saveUser(uid);
    rmrf(st.dir); fs.mkdirSync(st.dir, { recursive: true }); st.files = [];
    const head = `${sign > 0 ? '➕ Добавлено' : '➖ Убрано'} по скринам: ${sign > 0 ? items.reduce((a, i) => a + i.count, 0) : removed}`;
    await this.send(chat, head + '\n' + this.resultReport(items, skipped, warns));
    await this.showTable(chat, t, st);
    if (skipped.length) await this.startPending(chat, st, skipped, sign);
  }
}

Object.assign(Bot.prototype, groups.methods);
module.exports = { Bot, log, kb, sleep, rid };
