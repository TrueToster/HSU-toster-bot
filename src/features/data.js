'use strict';
// Функция «Данные группы» — кнопочный вариант: /data открывает панель (экспорт, импорт, git). Команды запоминать не нужно.
const { Feature } = require('./index');
const { kb } = require('../docs/explorer');
const { esc } = require('../docs/engine');
const { CATEGORIES } = require('../providers');
const { CAT_RU } = require('../datasvc');
const { UserError, userName, splitArgs } = require('../util');
const { Command } = require('../cmdkit');

const strip = s => String(s).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const CAT_ICON = { templates: '🧩 Шаблоны', docs: '📄 Документы', birthdays: '🎂 Дни рождения', holidays: '🎉 Праздники' };

class Data extends Feature {
  constructor(bot) {
    super(bot);
    this.name = 'data'; this.title = 'Данные группы: экспорт/импорт и git (меню /data)'; this.default = true;
    this.perms = { data_manage: false, data_git: false }; this.commands = ['data'];
    this.wz = new Map();
    this.cmd = new Command(this, { name: 'data', title: '💾 Данные группы', subs: this.subs() });
    return this;
  }
  get svc() { return this.bot.data; }
  cb(c) { return `f:data:${c}`; }
  help() { return '<b>💾 Данные группы</b>\nОткройте <code>/data</code> — кнопки для экспорта, импорта и резервной копии в git (владелец группы и @' + this.cfg.developer_usernames[0] + ').'; }
  // без аргументов — гайд по командам и кнопки; с аргументами — обычная команда
  async handle(cmd, ctx) {
    if (!ctx.args.trim()) {
      if (!await this.allowed(ctx.g, 'data_manage', ctx.user) && !await this.allowed(ctx.g, 'data_git', ctx.user)) return this.deny(ctx);
      return this.main(ctx, null, this.cmd.guide());
    }
    return this.cmd.dispatch(ctx);
  }
  async tick(g) {
    if (!await this.svc.due(g)) return;
    const prev = this.svc.state(g).last; const text = await this.svc.syncNow(g); const now = this.svc.state(g).last;
    if (now && !now.ok && (!prev || prev.ok)) await this.send(g.id, `⚠️ Резервное копирование в git не удалось:\n${text}\nПовторю через час. Откройте /data → Git.`, undefined, { silentFail: true });
  }
  async put(ctx, mid, text, markup) {
    if (mid) return this.bot.edit(ctx.chat, mid, text, markup);
    return this.bot.send(ctx.chat, text, markup, { thread: ctx.thread, replyTo: ctx.m && ctx.m.message_id, silentFail: true });
  }
  async main(ctx, mid, guide) {
    const mg = await this.allowed(ctx.g, 'data_manage', ctx.user), gt = await this.allowed(ctx.g, 'data_git', ctx.user);
    const rows = []; const r1 = [];
    if (mg) r1.push(['📤 Экспорт', this.cb('e')], ['📥 Импорт', this.cb('i')]);
    if (r1.length) rows.push(r1);
    if (gt) rows.push([['🔗 Git: резервная копия', this.cb('g')]]);
    rows.push([['⬅️ Меню', 'f:menu:h']]);
    const s = this.svc.state(ctx.g);
    return this.put(ctx, mid, `${guide ? guide + '\n\n<b>Или кнопками:</b>' : '💾 <b>Данные группы</b>'}\nGit: ${s.on ? '🟢 включена синхронизация' : '⚪ выключена'}. Экспорт приходит вам в личный чат с ботом (откройте его и нажмите Start).`, kb(rows));
  }
  catRows(code, withAll) {
    const rows = []; if (withAll) rows.push([['📦 Всё архивом', this.cb(`${code}:all`)]]);
    const b = CATEGORIES.map(c => [CAT_ICON[c] || c, this.cb(`${code}:${c}`)]);
    for (let i = 0; i < b.length; i += 2) rows.push(b.slice(i, i + 2));
    rows.push([['⬅️ Назад', this.cb('m')]]); return rows;
  }
  async git(ctx, mid) {
    const s = this.svc.state(ctx.g); const g = ctx.g;
    const rows = [[['➕ Подключить репозиторий', this.cb('ga')]]];
    rows.push([[s.on ? '⏸ Выключить синхронизацию' : '▶️ Включить синхронизацию', this.cb(s.on ? 'goff' : 'gon')], ['⏫ Выгрузить сейчас', this.cb('gn')]]);
    rows.push([['🗂 Что синхронизировать', this.cb('gs')]]);
    const need = s.repos.filter(r => r.type === 'close' && !this.svc.usable(g, r));
    if (need.length) rows.push([['🔑 Отправить токен', this.cb('gt')]]);
    if (s.repos.length) rows.push([['📥 Восстановить из репозитория', this.cb('gr')], ['🗑 Отвязать', this.cb('gd')]]);
    rows.push([['⬅️ Назад', this.cb('m')]]);
    return this.put(ctx, mid, this.svc.statusHtml(g) + '\n\n<i>Режим «хранилище» пока не реализован.</i>', kb(rows));
  }
  repoRows(code, g) { const rows = this.svc.state(g).repos.map(r => [[`${r.id} ${r.type === 'close' ? '🔒' : '🌐'} ${r.url.replace(/^https?:\/\//, '').slice(0, 30)}`, this.cb(`${code}:${r.id}`)]]); rows.push([['⬅️ Назад', this.cb('g')]]); return rows; }
  wkey(ctx) { return `${ctx.chat}:${ctx.user.id}`; }

  async onCallback(cq, g, rest, ctx0) {
    const ctx = { ...ctx0, g, m: cq.message }; const mid = cq.message.message_id; const [code, a1] = rest.split(':');
    const GIT = new Set(['g', 'ga', 'gab', 'gon', 'goff', 'gn', 'gs', 'gc', 'gt', 'gt1', 'gr', 'gr1', 'gry', 'gd', 'gd1', 'gdy']);
    const perm = GIT.has(code) ? 'data_git' : 'data_manage';
    if (!await this.allowed(g, perm, ctx.user)) return 'Нет прав (нужен владелец группы или выданное право).';
    try {
      switch (code) {
        case 'm': return this.main(ctx, mid);
        case 'e': if (!a1) return this.put(ctx, mid, '📤 <b>Экспорт</b> — что прислать вам в личку?', kb(this.catRows('e', true)));
          return strip(await this.svc.exportScope(g, cq.from, a1 === 'all' ? { kind: 'all' } : { kind: 'cat', cat: a1 }));
        case 'i': if (!a1) return this.put(ctx, mid, '📥 <b>Импорт</b> — что загрузить из файла?', kb(this.catRows('i', true)));
          return this.importAsk(ctx, mid, a1);
        case 'g': return this.git(ctx, mid);
        case 'ga': this.wz.set(this.wkey(ctx), { mid }); return this.put(ctx, mid, '➕ <b>Новый репозиторий</b>\nРепозиторий нужен приватный: бот попросит токен с правом записи. В какую ветку выгружать?', kb([[['main', this.cb('gab:main')], ['master', this.cb('gab:master')], ['Другая…', this.cb('gab:*')]], [['⬅️ Назад', this.cb('g')]]]));
        case 'gab': { const w = this.wz.get(this.wkey(ctx)); if (!w || w.mid !== mid) return 'Меню устарело — начните заново.';
          if (a1 === '*') { await this.put(ctx, mid, 'Напишите название ветки (вопрос придёт отдельным сообщением).', kb([[['✖️ Отмена', this.cb('g')]]])); return this.ask(ctx, mid, 'название ветки?', (t) => { w.branch = t; return this.askUrl(ctx, mid, w); }); }
          w.branch = a1; return this.askUrl(ctx, mid, w); }
        case 'gon': case 'goff': { const t = this.svc.setOn(g, code === 'gon'); await this.git(ctx, mid); return strip(t); }
        case 'gn': { await this.put(ctx, mid, '⏳ Синхронизирую…', undefined); const t = await this.svc.syncNow(g); await this.git(ctx, mid); return strip(t).slice(0, 190); }
        case 'gs': case 'gc': {
          const st = this.svc.state(g);
          if (code === 'gc') { const set = new Set(st.cats); set.has(a1) ? set.delete(a1) : set.add(a1); if (!set.size) return 'Нужно оставить хотя бы один раздел.'; st.cats = CATEGORIES.filter(c => set.has(c)); this.svc.save(g); }
          const rows = CATEGORIES.map(c => [[(st.cats.includes(c) ? '✅ ' : '⬜ ') + (CAT_ICON[c] || c), this.cb(`gc:${c}`)]]); rows.push([['⬅️ Назад', this.cb('g')]]);
          return this.put(ctx, mid, '🗂 <b>Что синхронизировать с git</b>\nОтметьте разделы. Остальное остаётся только на сервере.', kb(rows));
        }
        case 'gt': return this.put(ctx, mid, '🔑 Для какого репозитория отправить токен?', kb(this.svc.state(g).repos.filter(r => r.type === 'close').map(r => [[`${r.id} ${r.url.replace(/^https?:\/\//, '').slice(0, 30)}`, this.cb(`gt1:${r.id}`)]]).concat([[['⬅️ Назад', this.cb('g')]]])));
        case 'gt1': { const repo = this.svc.findRepo(g, a1); const t = this.svc.requestToken(g, cq.from, repo); return this.tokenScreen(ctx, mid, t); }
        case 'gr': return this.put(ctx, mid, '📥 Из какого репозитория восстановить данные? (текущие данные выбранных разделов будут заменены)', kb(this.repoRows('gr1', g)));
        case 'gr1': return this.put(ctx, mid, `📥 Восстановить из <code>${esc(a1)}</code>? Данные группы разделов (${this.svc.catList(g)}) будут заменены содержимым репозитория.`, kb([[['✅ Да', this.cb(`gry:${a1}`)], ['↩️ Нет', this.cb('g')]]]));
        case 'gry': { const t = await this.svc.restore(g, a1, this.svc.state(g).cats); await this.git(ctx, mid); return strip(t).slice(0, 190); }
        case 'gd': return this.put(ctx, mid, '🗑 Какой репозиторий отвязать?', kb(this.repoRows('gd1', g)));
        case 'gd1': return this.put(ctx, mid, `🗑 Отвязать <code>${esc(a1)}</code>? Токен будет удалён с сервера.`, kb([[['✅ Да', this.cb(`gdy:${a1}`)], ['↩️ Нет', this.cb('g')]]]));
        case 'gdy': { const t = this.svc.delRepo(g, a1); await this.git(ctx, mid); return strip(t); }
        case 'c': this.bot.cancelInput(ctx); this.wz.delete(this.wkey(ctx)); return this.main(ctx, mid);
        default: return 'Эта кнопка устарела.';
      }
    } catch (e) { if (e instanceof UserError) return strip(e.message).slice(0, 190); throw e; }
  }
  async tokenScreen(ctx, mid, text) {
    const rows = [[['💬 Открыть чат с ботом', `https://t.me/${this.bot.username}`]], [['⬅️ К Git', this.cb('g')]]];
    const markup = { inline_keyboard: rows.map(r => r.map(([text, x]) => /^https:/.test(x) ? { text, url: x } : { text, callback_data: x })) };
    return this.put(ctx, mid, text, markup);
  }
  async ask(ctx, mid, q, fn) {
    const mention = `<a href="tg://user?id=${ctx.user.id}">${esc(userName(ctx.user))}</a>`;
    const r = await this.bot.send(ctx.chat, `${mention}, ${q}\n<i>Отмена — /cancel</i>`, { force_reply: true, selective: true }, { thread: ctx.thread, silentFail: true });
    this.bot.awaitInput(ctx, async (m, text) => {
      await this.bot.safeDelete(ctx.chat, r); await this.bot.safeDelete(ctx.chat, m);
      try { await fn(text, m); } catch (e) { if (e instanceof UserError) { await this.send(ctx.chat, `⚠️ ${esc(e.message)}`, undefined, { thread: ctx.thread, silentFail: true }); return this.git(ctx, mid); } throw e; }
    });
  }
  async askUrl(ctx, mid, w) {
    await this.put(ctx, mid, `Ветка: <code>${esc(w.branch)}</code>. Теперь пришлите ссылку на репозиторий (вопрос придёт отдельным сообщением).`, kb([[['✖️ Отмена', this.cb('g')]]]));
    return this.ask(ctx, mid, 'ссылка на репозиторий (https://…)?', async (url) => {
      this.wz.delete(this.wkey(ctx));
      const r = await this.svc.addRepo(ctx.g, ctx.user, { branch: w.branch, url });
      return this.tokenScreen(ctx, mid, r.text);
    });
  }
  async importAsk(ctx, mid, cat) {
    await this.put(ctx, mid, `📥 Пришлите файл (${cat === 'all' ? 'архив .tar.gz из экспорта' : '.json или архив'}) следующим сообщением.`, kb([[['✖️ Отмена', this.cb('c')]]]));
    this.bot.awaitInput(ctx, async (m) => {
      let text;
      try { text = await this.svc.importScope(ctx.g, m, cat === 'all' ? { kind: 'all' } : { kind: 'cat', cat }); }
      catch (e) { if (!(e instanceof UserError)) throw e; text = `⚠️ ${esc(e.message)}`; }
      await this.main(ctx, mid); await this.send(ctx.chat, text, undefined, { thread: ctx.thread, silentFail: true });
    });
  }

  subs() {
    const scopeHelp = 'all (всё архивом) | templates | template "имя" | docs | doc "шаблон" ["документ"] | birthdays | holidays';
    return [
      { name: 'export', usage: `export [${scopeHelp}]`, desc: 'прислать данные файлом вам в личку. Без аргументов — архив .tar.gz всей даты группы', perm: 'data_manage',
        example: 'export doc "Досье игрока" "Иван"',
        run: async (ctx, a) => this.reply(ctx, await this.svc.exportScope(ctx.g, ctx.user, this.svc.parseScope(a))) },
      { name: 'import', usage: 'import [раздел как в export]  (+ приложите файл или ответьте командой на файл)', desc: 'загрузить данные из файла. Для всей даты нужен архив из export', perm: 'data_manage',
        example: 'import birthdays',
        run: async (ctx, a) => this.reply(ctx, await this.svc.importScope(ctx.g, ctx.m, this.svc.parseScope(a.filter(x => !/^replace$/i.test(x))), { replace: a.some(x => /^replace$/i.test(x)) })) },
      { name: 'gitrep', usage: 'gitrep add ветка ссылка  |  gitrep del ссылка_или_номер  |  gitrep token номер  |  gitrep list',
        desc: 'репозитории (всегда приватные): после add токен с правом записи присылается мне в личку в течение 5 минут', perm: 'data_git', min: 1,
        example: 'gitrep add main https://github.com/user/repo.git',
        run: async (ctx, a) => {
          const w = a[0].toLowerCase();
          if (w === 'add') {
            const rest = a.slice(1).filter(x => !/^(close|private)$/i.test(x));
            if (rest.length < 2) throw new UserError('Формат: gitrep add ветка ссылка');
            const r = await this.svc.addRepo(ctx.g, ctx.user, { branch: rest[0], url: rest[1] }); return this.reply(ctx, r.text);
          }
          if (w === 'del') { if (!a[1]) throw new UserError('Укажите ссылку или номер репозитория.'); return this.reply(ctx, this.svc.delRepo(ctx.g, a[1])); }
          if (w === 'token') {
            if (!a[1]) throw new UserError('Укажите номер репозитория (r1, r2...).');
            const repo = this.svc.findRepo(ctx.g, a[1]); if (repo.type !== 'close') throw new UserError('Токен нужен только приватным (close) репозиториям.');
            return this.reply(ctx, this.svc.requestToken(ctx.g, ctx.user, repo));
          }
          if (w === 'list') return this.reply(ctx, this.svc.statusHtml(ctx.g));
          throw new UserError('Действие: add, del, token или list.');
        } },
      { name: 'git', usage: 'git on|off  |  git sync|storage  |  git select all|разделы  |  git now  |  git restore [номер] [разделы]  |  git status',
        desc: 'on/off — включить/выключить синхронизацию; sync — режим резервной копии (раз в 8 часов), storage — файлы только в git (пока не готов); select — что синхронизировать; now — выгрузить сейчас; restore — загрузить данные из репозитория в группу',
        perm: 'data_git',
        run: async (ctx, a) => {
          const w = (a[0] || 'status').toLowerCase(); const g = ctx.g;
          if (w === 'status') return this.reply(ctx, this.svc.statusHtml(g));
          if (w === 'on' || w === 'off') return this.reply(ctx, this.svc.setOn(g, w === 'on'));
          if (w === 'sync' || w === 'storage') return this.reply(ctx, this.svc.setMode(g, w));
          if (w === 'select') return this.reply(ctx, this.svc.setCats(g, a.slice(1).flatMap(x => x.split(/[,\s]+/)).filter(Boolean)));
          if (w === 'now') { await this.reply(ctx, '⏳ Синхронизирую…'); return this.reply(ctx, await this.svc.syncNow(g, a[1])); }
          if (w === 'restore') {
            const rest = a.slice(1); const repoRef = rest[0] && /^r\d+$|^https?:/i.test(rest[0]) ? rest.shift() : null;
            const cats = rest.flatMap(x => x.split(/[,\s]+/)).filter(Boolean).map(x => x.toLowerCase()).filter(x => x !== 'all');
            return this.reply(ctx, await this.svc.restore(g, repoRef, cats));
          }
          throw new UserError('Не понял. Доступно: on, off, sync, storage, select, now, restore, status.');
        } },
    ];
  }
}

module.exports = Data;