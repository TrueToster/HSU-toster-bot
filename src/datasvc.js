'use strict';
// Сервис данных группы: экспорт/импорт и git-синхронизация. Не знает про интерфейс — им пользуются и командный (A), и кнопочный (B) варианты.
// Ошибки пользователя — UserError (текст можно показывать как есть).
const { UserError } = require('./util');
const { GitError, checkUrl, checkBranch } = require('./gitsync');
const { CATEGORIES } = require('./providers');
const archive = require('./archive');
const { esc } = require('./docs/engine');

const TOKEN_TTL_MS = 5 * 60 * 1000;
const MAX_REPOS = 3;
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
const CAT_RU = { templates: 'шаблоны', docs: 'документы', birthdays: 'дни рождения', holidays: 'праздники' };

class DataService {
  constructor(bot) { this.bot = bot; }
  get cfg() { return this.bot.cfg; }

  // ---------- состояние git у группы
  state(g) {
    const d = this.bot.featureData(g, 'data');
    const s = d.git = d.git || {};
    if (!s.cats) s.cats = [...CATEGORIES];
    if (!s.repos) s.repos = [];
    if (!s.mode) s.mode = 'sync';
    if (s.on === undefined) s.on = false;
    if (!s.next) s.next = 1;
    return s;
  }
  save(g) { this.bot.store.saveGroup(g.id); }
  usable(g, repo) { return repo.type === 'close' && !!this.bot.secrets.get(g.id, repo.id); }
  findRepo(g, ref) {
    const s = this.state(g); const r = String(ref || '').trim().toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '');
    const hit = s.repos.find(x => x.id === r || x.url.toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '') === r);
    if (!hit) throw new UserError(`Нет такого репозитория. Список: /data git`);
    return hit;
  }
  catList(g) { return this.state(g).cats.map(c => CAT_RU[c] || c).join(', ') || '—'; }

  // ---------- экспорт / импорт
  parseScope(tokens) {       // ['template','Имя'] | ['doc','Шаблон','Документ'] | ['birthdays'] | []
    const w = (tokens[0] || '').toLowerCase();
    if (!w || w === 'all') return { kind: 'all' };
    if (w === 'template' || w === 'templates') return tokens[1] ? { kind: 'template', tname: tokens[1] } : { kind: 'cat', cat: 'templates' };
    if (w === 'doc' || w === 'docs') {
      if (!tokens[1]) return { kind: 'cat', cat: 'docs' };
      return tokens[2] ? { kind: 'doc', tname: tokens[1], dname: tokens[2] } : { kind: 'doc', tname: tokens[1] };
    }
    if (this.bot.providers.has(w)) return { kind: 'cat', cat: w };
    throw new UserError(`Неизвестный раздел «${tokens[0]}». Доступно: ${['all', 'template', 'doc', ...this.bot.providerNames()].join(', ')}.`);
  }
  stamp() { return new Date().toISOString().slice(0, 10); }

  async exportScope(g, user, scope) {
    const bot = this.bot; let files, name;
    if (scope.kind === 'all') { files = bot.collectBundle(g, bot.providerNames()); name = `group_${g.id}_${this.stamp()}.tar.gz`; }
    else if (scope.kind === 'cat') { files = bot.collectBundle(g, [scope.cat]); name = `${scope.cat}_${this.stamp()}`; }
    else if (scope.kind === 'template') {
      const t = bot.docSpace(g).template(scope.tname); files = bot.collectBundle(g, ['templates'], { only: t.name }); name = `template_${t.name}`;
    } else {
      const s = bot.docSpace(g);
      const only = scope.dname ? (() => { const h = s.findDoc(scope.dname, scope.tname); return `${h.template}/${h.name}`; })() : s.template(scope.tname).name;
      files = bot.collectBundle(g, ['docs'], { only }); name = scope.dname ? `doc_${scope.dname}` : `docs_${scope.tname}`;
    }
    if (!files.length) throw new UserError('Экспортировать нечего — данных нет.');
    let data, fname, mime;
    if (files.length === 1 && scope.kind !== 'all') { data = files[0].data; fname = name + '.json'; mime = 'application/json'; }
    else { data = archive.pack(files); fname = name.endsWith('.tar.gz') ? name : name + '.tar.gz'; mime = 'application/gzip'; }
    const ok = await bot.sendToUser(user.id, fname, data, mime, `📦 Экспорт: ${esc(fname)}`);
    if (!ok) throw new UserError(`Не могу написать вам в личку. Откройте чат с @${bot.username}, нажмите Start и повторите команду.`);
    return `📤 Отправил вам в личку: ${esc(fname)} (файлов внутри: ${files.length})`;
  }

  // Достаёт файл из сообщения (вложение или ответ на сообщение с файлом)
  async takeFile(m) {
    const f = await this.bot.fetchDocument(m, MAX_IMPORT_BYTES);
    if (!f) throw new UserError('Приложите файл к команде (подпись к файлу) или ответьте командой на сообщение с файлом.');
    return f;
  }
  filesFrom(file, scope) {
    const isArc = /\.(tar\.gz|tgz|gz)$/i.test(file.name) || (file.data[0] === 0x1f && file.data[1] === 0x8b);
    if (isArc) { try { return { files: archive.unpack(file.data), isArc }; } catch (e) { throw new UserError('Не удалось прочитать архив: ' + e.message); } }
    let path;
    if (scope.kind === 'template') path = `templates/${scope.tname || 'x'}.json`;
    else if (scope.kind === 'doc') path = `docs/${scope.tname || 'x'}/${scope.dname || 'x'}.json`;
    else if (scope.kind === 'cat' && (scope.cat === 'birthdays' || scope.cat === 'holidays')) path = `${scope.cat}.json`;
    else if (scope.kind === 'cat' && scope.cat === 'templates') path = 'templates/x.json';
    else throw new UserError('Для импорта всей даты нужен архив .tar.gz, полученный через /data export.');
    return { files: [{ path, data: file.data }], isArc: false };
  }
  async importScope(g, m, scope, { replace = false } = {}) {
    const bot = this.bot; const file = await this.takeFile(m);
    const { files, isArc } = this.filesFrom(file, scope);
    let cats = null; const opts = {};
    if (scope.kind === 'cat') cats = [scope.cat];
    if (scope.kind === 'template') { cats = ['templates']; opts.rename = isArc ? undefined : scope.tname; opts.replace = replace || isArc; }
    if (scope.kind === 'doc') { cats = ['docs']; if (!isArc) { opts.templateName = scope.tname; opts.rename = scope.dname; } }
    if (scope.kind === 'all') cats = null;
    if (scope.kind === 'cat' && scope.cat === 'templates') opts.replace = true;
    const r = bot.applyBundle(g, files, cats, opts);
    if (!r.lines.length) throw new UserError('В файле не нашлось подходящих данных.' + (r.errs.length ? '\n' + r.errs.map(esc).join('\n') : ''));
    return `📥 Импортировано — ${r.lines.map(esc).join(', ')}` + (r.errs.length ? `\n⚠️ ${r.errs.slice(0, 8).map(esc).join('\n⚠️ ')}` : '');
  }

  // ---------- репозитории
  // Репозиторий всегда приватный: для резервной копии нужен токен с правом записи.
  async addRepo(g, user, { branch, url }) {
    const s = this.state(g);
    let b, u;
    try { b = checkBranch(branch); u = checkUrl(url, this.cfg.git_allow_file); } catch (e) { throw new UserError(e.message); }
    if (s.repos.length >= MAX_REPOS) throw new UserError(`Не больше ${MAX_REPOS} репозиториев на группу. Отвяжите ненужный: /data gitrep del`);
    if (s.repos.some(r => r.url.toLowerCase() === u.toLowerCase() && r.branch === b)) throw new UserError('Этот репозиторий и ветка уже подключены.');
    const repo = { id: 'r' + s.next, type: 'close', branch: b, url: u };
    s.next++; s.repos.push(repo); this.save(g);
    return { repo, text: this.requestToken(g, user, repo) };
  }
  requestToken(g, user, repo) {
    const bot = this.bot;
    bot.tokenWait.set(user.id, { gid: g.id, repoId: repo.id, until: Date.now() + TOKEN_TTL_MS });
    return `🔑 Репозиторий <code>${repo.id}</code> добавлен. В течение 5 минут пришлите токен доступа <b>мне в личку</b> (@${bot.username}; если бот молчит — нажмите там Start). Токену нужны права на чтение и запись содержимого только этого репозитория. Сообщение с токеном я сразу удалю.`;
  }
  // вызывается из личных сообщений; возвращает текст ответа или null, если это не токен
  async takeToken(user, chatId, m, text) {
    const bot = this.bot; const w = bot.tokenWait.get(user.id);
    if (!w) return null;
    if (Date.now() > w.until) { bot.tokenWait.delete(user.id); return '⌛ Время на отправку токена вышло. Повторите: /data gitrep token <номер> в группе.'; }
    const token = String(text || '').trim();
    if (!/^[\x21-\x7e]{8,300}$/.test(token)) return 'Это не похоже на токен (он без пробелов, от 8 символов). Пришлите токен или нажмите /cancel.';
    await bot.safeDelete(chatId, m);
    bot.tokenWait.delete(user.id);
    const g = bot.store.group(w.gid); const repo = this.state(g).repos.find(r => r.id === w.repoId);
    if (!repo) return 'Репозиторий уже отвязан.';
    try { await bot.gitsync.check(repo, token); }
    catch (e) { return `❌ Токен не подошёл: ${esc(e.message)}\nСообщение с ним я удалил. Повторите: /data gitrep token ${repo.id} в группе.`; }
    bot.secrets.set(g.id, repo.id, token);
    await bot.send(g.id, `🔑 Токен для репозитория <code>${repo.id}</code> принят. Включить синхронизацию: <code>/data git on</code>`, undefined, { silentFail: true });
    return `✅ Токен принят и сохранён для <code>${repo.id}</code> (${esc(repo.url)}). Сообщение с токеном удалено.`;
  }
  delRepo(g, ref) {
    const s = this.state(g); const r = this.findRepo(g, ref);
    s.repos = s.repos.filter(x => x.id !== r.id);
    this.bot.secrets.del(g.id, r.id); this.bot.gitsync.forget(g.id, r.id);
    if (!s.repos.length) s.on = false;
    this.save(g); return `🗑 Репозиторий <code>${r.id}</code> отвязан, токен удалён.`;
  }
  setOn(g, on) {
    const s = this.state(g);
    if (on && !s.repos.some(r => this.usable(g, r))) throw new UserError('Сначала подключите репозиторий и пришлите токен: /data gitrep add main <ссылка>');
    s.on = on; this.save(g);
    return on ? `🟢 Git-синхронизация включена (резервная копия раз в ${this.cfg.git_sync_interval_hours} ч, сейчас: ${this.catList(g)}).` : '⚪ Git-синхронизация выключена.';
  }
  setMode(g, mode) {
    const m = String(mode).toLowerCase();
    if (m === 'storage' || m === 'хранилище') throw new UserError('Режим «хранилище» (файлы только в git) пока не реализован. Сейчас доступен «sync» — резервное копирование.');
    if (m !== 'sync') throw new UserError('Режим: sync (резервное копирование).');
    this.state(g).mode = 'sync'; this.save(g); return '✅ Режим: sync (резервная копия).';
  }
  setCats(g, names) {
    const list = names.length === 1 && names[0].toLowerCase() === 'all' ? [...CATEGORIES] : names.map(n => n.toLowerCase());
    const bad = list.filter(n => !CATEGORIES.includes(n));
    if (bad.length || !list.length) throw new UserError(`Что синхронизировать: all или ${CATEGORIES.join(', ')} (через пробел/запятую).`);
    this.state(g).cats = [...new Set(list)]; this.save(g);
    return `✅ Синхронизируется: ${this.catList(g)}. Остальное остаётся только на сервере.`;
  }
  async syncNow(g, ref) {
    const s = this.state(g);
    const repos = ref ? [this.findRepo(g, ref)] : s.repos.filter(r => this.usable(g, r));
    if (!repos.length) throw new UserError('Нет репозитория с токеном для записи. /data gitrep add main <ссылка>');
    const lines = [];
    for (const r of repos) {
      try { const res = await this.bot.gitsync.sync(g, r, s.cats); lines.push(`✅ <code>${r.id}</code>: ${esc(res.text)}`); s.last = { ts: Date.now(), ok: true, repo: r.id }; }
      catch (e) {
        if (!(e instanceof GitError)) throw e;
        lines.push(`❌ <code>${r.id}</code>: ${esc(e.message)}`); s.last = { ts: Date.now(), ok: false, repo: r.id, msg: e.message };
      }
    }
    this.save(g); return lines.join('\n');
  }
  async restore(g, ref, cats) {
    const r = this.findRepo(g, ref || (this.state(g).repos[0] || {}).id);
    let files;
    try { files = await this.bot.gitsync.read(g, r, cats); } catch (e) { if (e instanceof GitError) throw new UserError('Не удалось прочитать репозиторий: ' + esc(e.message)); throw e; }
    const res = this.bot.applyBundle(g, files, cats && cats.length ? cats : null, { replace: true });
    if (!res.lines.length) throw new UserError('В репозитории нет данных этой группы.');
    return `📥 Восстановлено из <code>${r.id}</code>: ${res.lines.map(esc).join(', ')}` + (res.errs.length ? `\n⚠️ ${res.errs.slice(0, 6).map(esc).join('\n⚠️ ')}` : '');
  }
  async due(g) {          // для планировщика
    const s = this.state(g); if (!s.on || s.mode !== 'sync') return false;
    const gap = (s.last && !s.last.ok ? 1 : this.cfg.git_sync_interval_hours) * 3600 * 1000;
    return !s.last || Date.now() - s.last.ts >= gap;
  }
  statusHtml(g) {
    const s = this.state(g);
    const repos = s.repos.map(r => `• <code>${r.id}</code> ${r.type === 'close' ? '🔒' : '🌐'} ${esc(r.url)} @${esc(r.branch)}${r.type === 'close' ? (this.usable(g, r) ? '' : ' — ⏳ ждёт токен') : ' — только чтение'}`).join('\n') || '— репозиториев нет';
    const last = s.last ? `${s.last.ok ? '✅' : '❌'} ${new Date(s.last.ts).toISOString().replace('T', ' ').slice(0, 16)} UTC (${s.last.repo})${s.last.ok ? '' : ': ' + esc(s.last.msg || '')}` : 'ещё не было';
    return `🔗 <b>Git-синхронизация</b>: ${s.on ? '🟢 включена' : '⚪ выключена'}\nРежим: ${s.mode} (резервная копия раз в ${this.cfg.git_sync_interval_hours} ч)\nСинхронизируется: ${this.catList(g)}\nПоследняя: ${last}\n\n${repos}`;
  }
}

module.exports = { DataService, CAT_RU, TOKEN_TTL_MS };
