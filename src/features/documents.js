'use strict';
// Функция «Документы и шаблоны» — кнопочный вариант: всё делается через меню (/docs, /templates или /menu), команды помнить не нужно.
// Ввод текста — мастером: бот присылает вопрос (с force_reply), следующее сообщение пользователя становится ответом.
const { Feature } = require('./index');
const { Explorer, kb, short } = require('../docs/explorer');
const { DocSpace, DocError, KIND_RU, esc } = require('../docs/engine');
const { UserError, userName, splitArgs } = require('../util');
const { Command } = require('../cmdkit');
const { DocSpace: DS } = require('../docs/engine');

const stripTags = s => String(s).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const KIND_BTN = [['text', '🔤 Текст'], ['number', '🔢 Число'], ['date', '📅 Дата'], ['one', '☑️ Один из списка'], ['many', '✅ Несколько из списка']];

class Documents extends Feature {
  constructor(bot) {
    super(bot);
    this.name = 'documents'; this.title = 'Документы и шаблоны (меню /docs)'; this.default = false;
    this.perms = { templates_edit: false, docs_edit: false, docs_view: true };
    this.commands = ['docs', 'templates'];
    this.explorer = new Explorer(this, { rootRows: (c, s) => this.rootRows(c, s), folderRows: (c, t, s) => this.folderRows(c, t, s), docRows: (c, h, s) => this.docRows(c, h, s) });
    this.tpl = new Command(this, { name: 'templates', title: '🧩 Шаблоны документов (до 5 на группу)', subs: this.templateSubs() });
    this.docs = new Command(this, { name: 'docs', title: '📄 Документы', subs: this.docSubs() });
    this.wz = new Map();        // 'chat:uid' -> состояние мастера
    this.prompts = new Map();   // 'chat:uid' -> id сообщения-вопроса
    return this;
  }
  help() { return `<b>🧩📄 Документы</b> (включите: /settings documents on)\nВсё можно и кнопками (<code>/docs</code> или <code>/menu</code>), и командами:\n${this.tpl.guide()}\n\n${this.docs.guide()}\nКоманда без аргументов показывает свой гайд и кнопки.`; }
  onEnable(g) { this.docSpace(g).ensure(); }
  cb(code) { return `f:${this.name}:${code}`; }
  S(g) { return this.docSpace(g); }

  // ------------------------------------------------------------ вспомогательное
  async can(ctx, perm) { return this.allowed(ctx.g, perm, ctx.user); }
  ss(ctx, mid) { return this.explorer.getSess(ctx.chat, mid) || {}; }
  setSs(ctx, mid, patch) { this.explorer.setSess(ctx.chat, mid, { ...this.ss(ctx, mid), ...patch }); }
  async put(ctx, mid, text, markup, patch) {      // показать экран в панели (или отправить новую панель) + обновить сессию
    if (mid) { await this.bot.edit(ctx.chat, mid, text.length > 4000 ? text.slice(0, 4000) + '…' : text, markup); if (patch) this.setSs(ctx, mid, patch); return mid; }
    const r = await this.bot.send(ctx.chat, text, markup, { thread: ctx.thread, replyTo: ctx.m && ctx.m.message_id, silentFail: true });
    if (r) this.explorer.setSess(ctx.chat, r.message_id, patch || {});
    return r && r.message_id;
  }
  wkey(ctx) { return `${ctx.chat}:${ctx.user.id}`; }
  clearWizard(ctx) {
    const k = this.wkey(ctx); this.wz.delete(k); this.bot.cancelInput(ctx);
    const p = this.prompts.get(k); if (p) { this.prompts.delete(k); this.bot.safeDelete(ctx.chat, { message_id: p }); }
  }
  // вопрос пользователю: отдельное сообщение с force_reply; следующее его сообщение приходит в onInput(m, text, ctx2)
  async ask(ctx, text, onInput) {
    const k = this.wkey(ctx);
    const prev = this.prompts.get(k); if (prev) await this.bot.safeDelete(ctx.chat, { message_id: prev });
    const mention = `<a href="tg://user?id=${ctx.user.id}">${esc(userName(ctx.user))}</a>`;
    const r = await this.bot.send(ctx.chat, `${mention}, ${text}\n<i>Отмена — /cancel</i>`, { force_reply: true, selective: true, input_field_placeholder: 'Ответ…' }, { thread: ctx.thread, silentFail: true });
    this.prompts.set(k, r && r.message_id);
    this.bot.awaitInput(ctx, async (m, t, c2) => {
      this.prompts.delete(k);
      await this.bot.safeDelete(ctx.chat, r); await this.bot.safeDelete(ctx.chat, m);
      try { await onInput(m, t, { ...ctx, m }); }
      catch (e) {
        if (e instanceof DocError || e instanceof UserError) return this.ask(ctx, `⚠️ ${esc(e.message)}\n${text}`, onInput);
        throw e;
      }
    });
  }
  denyAlert(perm) { return perm === 'docs_view' ? 'Нет прав на просмотр документов.' : 'Нет прав на это действие (нужен владелец группы или выданное право).'; }

  // ------------------------------------------------------------ команды: открыть меню
  // без аргументов — гайд по командам и кнопки; с аргументами — обычная команда
  async handle(cmd, ctx) {
    const c = cmd === 'templates' ? this.tpl : this.docs;
    if (ctx.args.trim()) return c.dispatch(ctx);
    if (!await this.can(ctx, 'docs_view')) return this.deny(ctx);
    return cmd === 'templates' ? this.screenTemplates(ctx, null, c.guide()) : this.screenMain(ctx, null, c.guide());
  }
  async screenMain(ctx, mid, guide) {
    const s = this.S(ctx.g); const nt = s.templates().length;
    return this.put(ctx, mid, guide ? `${guide}\n\n<b>Или кнопками:</b>` : `📄 <b>Документы</b>\nШаблонов: ${nt}/${s.lim.templates}. Выберите действие:`,
      kb([[['🗂 Проводник', this.cb('x:r')], ['🔎 Поиск', this.cb('q')]], [['➕ Новый документ', this.cb('nd')], ['🧩 Шаблоны', this.cb('tm')]], [['⬅️ Меню', 'f:menu:h']]]));
  }

  // ------------------------------------------------------------ строки кнопок для проводника
  async rootRows(ctx, sess) {
    const rows = [[['🔎 Поиск', this.cb('q')]]];
    if (await this.can(ctx, 'docs_edit')) rows.unshift([['➕ Новый документ', this.cb('nd')]]);
    rows.push([['⬅️ Назад', this.cb('m')]]); return rows;
  }
  async folderRows(ctx, tname, sess) {
    const rows = [[['📊 Значения пункта', this.cb('mv')], ['🔎 Поиск здесь', this.cb('qh')]]];
    if (await this.can(ctx, 'docs_edit')) rows.unshift([['➕ Документ в эту папку', this.cb('ndn')]]);
    return rows;
  }
  async docRows(ctx, h, sess) {
    const rows = [];
    if (await this.can(ctx, 'docs_edit')) rows.push([['✏️ Заполнить всё', this.cb('fa')], ['✏️ Один пункт', this.cb('fp')]], [['🗑 Удалить', this.cb('dd')]]);
    rows.push([['📤 Экспорт мне в личку', this.cb('de')]]);
    return rows;
  }

  // ------------------------------------------------------------ callback-маршрутизатор
  async onCallback(cq, g, rest, ctx0) {
    const ctx = { ...ctx0, g, m: cq.message }; const mid = cq.message.message_id;
    if (!await this.can(ctx, 'docs_view')) return this.denyAlert('docs_view');
    if (rest.startsWith('x:')) return this.explorer.onCallback(cq, g, rest, ctx0);
    const [code, a1] = rest.split(':'); const EDIT = { nd: 'docs_edit', nd1: 'docs_edit', ndn: 'docs_edit', fa: 'docs_edit', fp: 'docs_edit', fp1: 'docs_edit', dd: 'docs_edit', ddy: 'docs_edit',
      tn: 'templates_edit', af: 'templates_edit', afk: 'templates_edit', df: 'templates_edit', df1: 'templates_edit', tdd: 'templates_edit', tdy: 'templates_edit', ti: 'templates_edit', tim: 'templates_edit' };
    if (EDIT[code] && !await this.can(ctx, EDIT[code])) return this.denyAlert(EDIT[code]);
    const wz = this.wz.get(this.wkey(ctx));
    if (['fv', 'ft', 'fd', 'fs', 'fc', 'fx', 'afk', 'df1'].includes(code) && code !== 'afk' && code !== 'df1' && (!wz || wz.mid !== mid)) return 'Это меню заполнения другого пользователя (или оно устарело).';
    const T = () => { const s = this.ss(ctx, mid); return s.t && s.t[s.ti]; };
    switch (code) {
      case 'm': return this.screenMain(ctx, mid);
      case 'c': this.clearWizard(ctx); return this.screenMain(ctx, mid);
      // ---- новый документ
      case 'nd': return this.pickTemplate(ctx, mid, '➕ <b>Новый документ</b>\nВыберите шаблон:', 'nd1');
      case 'nd1': { const t = (this.ss(ctx, mid).tl || [])[+a1]; if (!t) return 'Меню устарело.'; return this.newDocName(ctx, mid, t); }
      case 'ndn': { const t = T(); if (!t) return 'Меню устарело.'; return this.newDocName(ctx, mid, t); }
      // ---- заполнение
      case 'fa': case 'fp': case 'fp1': return this.startFill(ctx, mid, code, a1);
      case 'fv': case 'ft': case 'fd': case 'fs': case 'fc': case 'fx': return this.fillAction(ctx, mid, wz, code, a1);
      case 'dd': return this.confirm(ctx, mid, `🗑 Удалить документ «${esc(this.curDocName(ctx, mid))}»?`, this.cb('ddy'), this.cb(`x:d:${this.ss(ctx, mid).di}`));
      case 'ddy': { const s = this.ss(ctx, mid); const h = this.S(g).deleteDoc(s.d[s.di], s.t[s.ti]); return this.explorer.onCallback(cq, g, `x:t:${s.ti}`, ctx0); }
      case 'de': { const s = this.ss(ctx, mid); try { return stripTags(await this.bot.data.exportScope(g, cq.from, { kind: 'doc', tname: s.t[s.ti], dname: s.d[s.di] })); } catch (e) { return this.errAlert(e); } }
      // ---- поиск
      case 'q': return this.pickTemplate(ctx, mid, '🔎 <b>Поиск</b>\nВ каком шаблоне искать?', 'q1');
      case 'qh': { const t = T(); if (!t) return 'Меню устарело.'; return this.searchCriteria(ctx, mid, { t, vals: {} }); }
      case 'q1': { const t = (this.ss(ctx, mid).tl || [])[+a1]; if (!t) return 'Меню устарело.'; return this.searchCriteria(ctx, mid, { t, vals: {} }); }
      case 'qb': this.clearWizard(ctx); return this.searchCriteria(ctx, mid, this.ss(ctx, mid).q);
      case 'qf': return this.searchField(ctx, mid, a1);
      case 'qv': return this.searchPick(ctx, mid, +a1);
      case 'qc': return this.searchClear(ctx, mid, a1);
      case 'qx': { const q = this.ss(ctx, mid).q; if (!q) return 'Меню устарело.'; q.vals = {}; q.show = null; return this.searchCriteria(ctx, mid, q); }
      case 'qr': return this.searchRun(ctx, mid);
      case 'qs': return this.searchShow(ctx, mid, a1);
      case 'qo': return this.searchOpen(ctx, mid, +a1);
      case 's': { const hit = (this.ss(ctx, mid).sr || [])[+a1]; if (!hit) return 'Список устарел, повторите поиск.';
        const sp = this.S(g); await this.send(ctx.chat, sp.viewHtml(sp.loadDoc(sp.findDoc(hit.n, hit.t))), undefined, { thread: ctx.thread, silentFail: true }); return; }
      case 'mv': return this.valuesStart(ctx, mid);
      case 'mv1': return this.valuesShow(ctx, mid, a1);
      // ---- шаблоны
      case 'tm': return this.screenTemplates(ctx, mid);
      case 'tt': return this.screenTemplate(ctx, mid, (this.ss(ctx, mid).tl || [])[+a1]);
      case 'tn': return this.newTemplate(ctx, mid);
      case 'af': return this.addFieldStart(ctx, mid);
      case 'afk': return this.addFieldKind(ctx, mid, a1);
      case 'df': return this.delFieldChoose(ctx, mid);
      case 'df1': return this.delFieldDo(ctx, mid, a1);
      case 'te': { const tn = this.ss(ctx, mid).cur; try { return stripTags(await this.bot.data.exportScope(g, cq.from, { kind: 'template', tname: tn })); } catch (e) { return this.errAlert(e); } }
      case 'ti': return this.importTemplate(ctx, mid, this.ss(ctx, mid).cur);
      case 'tim': return this.importTemplate(ctx, mid, null);
      case 'tdd': return this.confirm(ctx, mid, `🗑 Удалить шаблон «${esc(this.ss(ctx, mid).cur)}»? Документы останутся.`, this.cb('tdy'), this.cb('tm'));
      case 'tdy': { const t = this.S(g).deleteTemplate(this.ss(ctx, mid).cur); await this.screenTemplates(ctx, mid); return `Шаблон «${t.name}» удалён.`; }
      default: return 'Эта кнопка устарела.';
    }
  }
  errAlert(e) { if (e instanceof DocError || e instanceof UserError) return e.message; throw e; }
  curDocName(ctx, mid) { const s = this.ss(ctx, mid); return (s.d && s.d[s.di]) || '?'; }
  async confirm(ctx, mid, text, yes, no) { return this.put(ctx, mid, text, kb([[['✅ Да', yes], ['↩️ Нет', no]]])); }
  // выбор шаблона; если шаблон один — вопрос пропускается
  async pickTemplate(ctx, mid, text, code) {
    const names = this.S(ctx.g).templateNames();
    if (!names.length) return 'Сначала создайте шаблон: 🧩 Шаблоны.';
    if (names.length === 1) {
      this.setSs(ctx, mid, { tl: names });
      return code === 'nd1' ? this.newDocName(ctx, mid, names[0]) : this.searchCriteria(ctx, mid, { t: names[0], vals: {} });
    }
    const rows = []; names.forEach((n, i) => { if (i % 2 === 0) rows.push([]); rows[rows.length - 1].push([`🧩 ${short(n)}`, this.cb(`${code}:${i}`)]); });
    rows.push([['⬅️ Назад', this.cb('m')]]);
    await this.put(ctx, mid, text, kb(rows), { tl: names });
  }

  // ------------------------------------------------------------ новый документ
  async newDocName(ctx, mid, tname) {
    this.wz.set(this.wkey(ctx), { kind: 'newdoc', mid, tname });
    await this.put(ctx, mid, `➕ Новый документ по шаблону «${esc(tname)}»\nОтвет бота придёт отдельным сообщением — напишите название документа.`, kb([[['✖️ Отмена', this.cb('c')]]]));
    await this.ask(ctx, `как назвать документ (шаблон «${esc(tname)}»)?`, async (m, text, c2) => {
      const h = this.S(ctx.g).createDoc(tname, text);
      await this.beginFill(ctx, mid, h, null);
    });
  }

  // ------------------------------------------------------------ заполнение документа (мастер)
  async startFill(ctx, mid, code, fid) {
    const s = this.ss(ctx, mid); const sp = this.S(ctx.g);
    const h = sp.loadDoc(sp.findDoc(s.d[s.di], s.t[s.ti]));
    if (!h.tpl) return 'Шаблон документа удалён — заполнять нельзя.';
    if (!h.tpl.fields.length) return 'В шаблоне нет пунктов. Добавьте их в 🧩 Шаблоны.';
    if (code === 'fp') {
      const rows = h.tpl.fields.map(f => [[`${f.id}. ${short(f.label)}`, this.cb(`fp1:${f.id}`)]]);
      rows.push([['⬅️ Назад', this.cb(`x:d:${s.di}`)]]);
      return this.put(ctx, mid, `✏️ <b>${esc(h.doc.name)}</b>\nКакой пункт изменить?`, kb(rows));
    }
    const queue = code === 'fp1' ? [Number(fid)] : h.tpl.fields.map(f => f.id);
    return this.beginFill(ctx, mid, h, queue);
  }
  async beginFill(ctx, mid, h, queue) {
    const tpl = h.tpl || this.S(ctx.g).template(h.hit.template);
    h.tpl = tpl;
    if (!tpl.fields.length) { await this.showDoc(ctx, mid, h); return; }
    const q = queue || tpl.fields.map(f => f.id);
    this.wz.set(this.wkey(ctx), { kind: 'fill', mid, tname: tpl.name, dname: h.doc.name, queue: q, i: 0, picked: [], docKey: null });
    return this.fillStep(ctx, mid);
  }
  async showDoc(ctx, mid, h) {
    const s = this.S(ctx.g); const hh = s.loadDoc(s.findDoc(h.doc.name, h.hit.template));
    const sess = this.ss(ctx, mid); const docs = s.listDocs(hh.hit.template);
    const ti = (sess.t || []).findIndex(x => x.toLowerCase() === hh.hit.template.toLowerCase());
    const sess2 = ti >= 0 ? { ...sess, ti, d: docs, di: docs.findIndex(x => x === hh.doc.name) } : { t: [hh.hit.template], ti: 0, d: docs, di: docs.findIndex(x => x === hh.doc.name) };
    const scr = await this.explorer.docScreen(ctx, sess2, sess2.di);
    this.wz.delete(this.wkey(ctx));
    await this.put(ctx, mid, scr.text, scr.markup, scr.sess);
  }
  async fillStep(ctx, mid) {
    const wz = this.wz.get(this.wkey(ctx)); if (!wz) return;
    const sp = this.S(ctx.g); const tpl = sp.template(wz.tname); const fid = wz.queue[wz.i];
    if (fid === undefined) { const h = sp.loadDoc(sp.findDoc(wz.dname, wz.tname)); return this.showDoc(ctx, mid, h); }
    const f = tpl.fields.find(x => x.id === fid);
    if (!f) { wz.i++; return this.fillStep(ctx, mid); }
    const h = sp.loadDoc(sp.findDoc(wz.dname, wz.tname)); const cur = sp.fmtValue(h.doc.values[String(f.id)]);
    const head = `✏️ <b>${esc(wz.dname)}</b> — пункт ${wz.i + 1}/${wz.queue.length}\n<b>${f.id}. ${esc(f.label)}</b> <i>(${KIND_RU[f.type.kind]})</i>\nСейчас: ${esc(cur || '—')}`;
    const common = [['⏭ Пропустить', this.cb('fs')], ['∅ Очистить', this.cb('fc')]]; const end = [['🏁 Закончить', this.cb('fx')]];
    wz.fid = fid;
    if (f.type.kind === 'one') {
      const rows = []; f.type.values.forEach((v, i) => { if (i % 2 === 0) rows.push([]); rows[rows.length - 1].push([short(v, 20), this.cb(`fv:${i}`)]); });
      rows.push(common, end);
      return this.put(ctx, mid, head + '\nВыберите значение:', kb(rows));
    }
    if (f.type.kind === 'many') {
      const rows = []; f.type.values.forEach((v, i) => { if (i % 2 === 0) rows.push([]); rows[rows.length - 1].push([(wz.picked.includes(v) ? '✅ ' : '⬜ ') + short(v, 18), this.cb(`ft:${i}`)]); });
      rows.push([['💾 Готово', this.cb('fd')]], common, end);
      return this.put(ctx, mid, head + '\nОтметьте значения и нажмите «Готово»:', kb(rows));
    }
    await this.put(ctx, mid, head + '\nНапишите значение — бот пришлёт вопрос отдельным сообщением.', kb([common, end]));
    const hint = f.type.kind === 'number' ? 'число' : f.type.kind === 'date' ? 'дата (31.12.2026)' : 'значение';
    await this.ask(ctx, `пункт «${esc(f.label)}»: ${hint}`, async (m, text) => { await this.applyValue(ctx, mid, wz, text); });
  }
  async applyValue(ctx, mid, wz, raw) {
    this.S(ctx.g).setValues(wz.dname, [{ id: wz.fid, raw }], wz.tname);
    wz.i++; wz.picked = []; return this.fillStep(ctx, mid);
  }
  async fillAction(ctx, mid, wz, code, a1) {
    const tpl = this.S(ctx.g).template(wz.tname); const f = tpl.fields.find(x => x.id === wz.fid);
    if (code === 'fx') { this.clearWizard(ctx); const h = this.S(ctx.g); return this.showDoc(ctx, mid, h.loadDoc(h.findDoc(wz.dname, wz.tname))); }
    this.bot.cancelInput(ctx); const p = this.prompts.get(this.wkey(ctx)); if (p) { this.prompts.delete(this.wkey(ctx)); await this.bot.safeDelete(ctx.chat, { message_id: p }); }
    if (code === 'fs') { wz.i++; wz.picked = []; return this.fillStep(ctx, mid); }
    if (code === 'fc') return this.applyValue(ctx, mid, wz, 'null');
    if (code === 'fv') return this.applyValue(ctx, mid, wz, f.type.values[+a1]);
    if (code === 'ft') { const v = f.type.values[+a1]; wz.picked = wz.picked.includes(v) ? wz.picked.filter(x => x !== v) : [...wz.picked, v]; return this.fillStep(ctx, mid); }
    if (code === 'fd') return this.applyValue(ctx, mid, wz, wz.picked.length ? wz.picked.join(', ') : 'null');
  }

  // ------------------------------------------------------------ поиск
  // q = { t: шаблон, vals: { <id пункта>: { op, value } }, show: id | null }
  async searchCriteria(ctx, mid, q) {
    if (!q) return 'Меню устарело.';
    const tpl = this.S(ctx.g).template(q.t); q.cur = null;
    const rows = tpl.fields.map(f => { const v = q.vals[f.id]; return [[`${f.id}. ${short(f.label, 18)}: ${v ? short(v.value, 16) : '—'}`, this.cb(`qf:${f.id}`)]]; });
    const n = Object.keys(q.vals).length;
    rows.push([[`🔎 Искать${n ? ` (условий: ${n})` : ''}`, this.cb('qr')], ['🧹 Сбросить', this.cb('qx')]], [['⬅️ Назад', this.cb('m')]]);
    await this.put(ctx, mid, `🔎 <b>Поиск: «${esc(tpl.name)}»</b>\nНажмите на пункт и задайте значение для поиска. Можно задать несколько — найдутся документы, где совпадают все.`, kb(rows), { q });
  }
  async searchField(ctx, mid, fid) {
    const q = this.ss(ctx, mid).q; if (!q) return 'Меню устарело.';
    const f = this.S(ctx.g).template(q.t).fields.find(x => String(x.id) === String(fid)); if (!f) return 'Пункт не найден.';
    q.cur = f.id; this.setSs(ctx, mid, { q });
    const clear = [['❌ Убрать условие', this.cb(`qc:${f.id}`)], ['⬅️ Назад', this.cb('qb')]];
    if (f.type.kind === 'one' || f.type.kind === 'many') {
      const rows = []; f.type.values.forEach((v, i) => { if (i % 2 === 0) rows.push([]); rows[rows.length - 1].push([short(v, 20), this.cb(`qv:${i}`)]); });
      rows.push(clear);
      return this.put(ctx, mid, `🔎 «${esc(f.label)}» — выберите значение для поиска:`, kb(rows), { q });
    }
    await this.put(ctx, mid, `🔎 «${esc(f.label)}» (${KIND_RU[f.type.kind]}) — напишите, что искать (вопрос придёт отдельным сообщением).`, kb([clear]), { q });
    await this.ask(ctx, `что искать в пункте «${esc(f.label)}»${f.type.kind === 'text' ? ' (часть текста)' : ''}?`, async (m, text) => {
      const qq = this.ss(ctx, mid).q || q; let v = text.trim();
      if (f.type.kind !== 'text') { const c = this.S(ctx.g).coerce(f, v); if (c.skip || c.value == null) throw new DocError('Нужно конкретное значение.'); v = c.value; }
      qq.vals[f.id] = { op: f.type.kind === 'text' ? '~' : '=', value: v };
      await this.searchCriteria(ctx, mid, qq);
    });
  }
  async searchPick(ctx, mid, i) {
    const q = this.ss(ctx, mid).q; if (!q || !q.cur) return 'Меню устарело.';
    const f = this.S(ctx.g).template(q.t).fields.find(x => x.id === q.cur);
    q.vals[f.id] = { op: '=', value: f.type.values[i] }; return this.searchCriteria(ctx, mid, q);
  }
  async searchClear(ctx, mid, fid) {
    const q = this.ss(ctx, mid).q; if (!q) return 'Меню устарело.';
    delete q.vals[fid]; this.bot.cancelInput(ctx); return this.searchCriteria(ctx, mid, q);
  }
  async searchRun(ctx, mid) {
    const q = this.ss(ctx, mid).q; if (!q) return 'Меню устарело.';
    const ids = Object.keys(q.vals); if (!ids.length) return 'Сначала задайте значение хотя бы для одного пункта.';
    const sp = this.S(ctx.g); const tpl = sp.template(q.t);
    const r = sp.query(q.t, { where: ids.map(id => ({ id, op: q.vals[id].op, value: q.vals[id].value })), show: q.show ? [q.show] : [] });
    const cond = ids.map(id => `${id}. ${esc((tpl.fields.find(f => String(f.id) === id) || {}).label)} ${q.vals[id].op === '=' ? '=' : '~'} «${esc(q.vals[id].value)}»`).join('; ');
    const rows = []; const shown = r.rows.slice(0, 20).map(x => ({ t: q.t, n: x.name }));
    shown.forEach((h, i) => { if (i % 2 === 0) rows.push([]); rows[rows.length - 1].push([`📄 ${short(h.n, 22)}`, this.cb(`qo:${i}`)]); });
    if (r.rows.length) {
      const cols = tpl.fields.map(f => [`${q.show === f.id ? '✅ ' : ''}${f.id}. ${short(f.label, 14)}`, this.cb(`qs:${f.id}`)]);
      rows.push([['Показать у всех пункт:', this.cb('x:n')]]);
      for (let k = 0; k < cols.length; k += 2) rows.push(cols.slice(k, k + 2));
    }
    rows.push([['✏️ Изменить условия', this.cb('qb')], ['⬅️ Назад', this.cb('m')]]);
    await this.put(ctx, mid, `${sp.queryHtml(r, 40)}\n<i>Условия: ${cond}</i>${r.rows.length > 20 ? '\nОткрыть можно первые 20.' : ''}`, kb(rows), { q, sr: shown });
  }
  async searchShow(ctx, mid, fid) {
    const q = this.ss(ctx, mid).q; if (!q) return 'Меню устарело.';
    q.show = q.show === Number(fid) ? null : Number(fid); return this.searchRun(ctx, mid);
  }
  async searchOpen(ctx, mid, i) {
    const s = this.ss(ctx, mid); const hit = s.sr && s.sr[i]; if (!hit) return 'Список устарел, повторите поиск.';
    const sp = this.S(ctx.g); const docs = sp.listDocs(hit.t);
    const sess = { t: [hit.t], ti: 0, d: docs, di: docs.indexOf(hit.n) };
    const scr = await this.explorer.docScreen(ctx, sess, sess.di);
    await this.put(ctx, mid, scr.text, scr.markup, { ...scr.sess, q: s.q, sr: s.sr });
  }
  // «все значения пункта по шаблону» (3.8)
  async valuesStart(ctx, mid) {
    const s = this.ss(ctx, mid); const tpl = this.S(ctx.g).template(s.t[s.ti]);
    const rows = tpl.fields.map(f => [[`${f.id}. ${short(f.label)}`, this.cb(`mv1:${f.id}`)]]);
    rows.push([['⬅️ Назад', this.cb(`x:t:${s.ti}`)]]);
    await this.put(ctx, mid, `📊 «${esc(tpl.name)}» — значения какого пункта показать?`, kb(rows));
  }
  async valuesShow(ctx, mid, fid) {
    const s = this.ss(ctx, mid); const sp = this.S(ctx.g); const r = sp.query(s.t[s.ti], { show: [fid] });
    await this.put(ctx, mid, sp.queryHtml(r, 60), kb([[['⬅️ К папке', this.cb(`x:t:${s.ti}`)]]]));
  }

  // ------------------------------------------------------------ шаблоны
  async screenTemplates(ctx, mid, guide) {
    if (!await this.can(ctx, 'docs_view')) return this.deny(ctx);
    const sp = this.S(ctx.g); const ts = sp.templates();
    const rows = []; ts.forEach((t, i) => { if (i % 2 === 0) rows.push([]); rows[rows.length - 1].push([`🧩 ${short(t.name)}`, this.cb(`tt:${i}`)]); });
    if (await this.can(ctx, 'templates_edit')) rows.push([['➕ Новый шаблон', this.cb('tn')], ['📥 Импорт шаблона', this.cb('tim')]]);
    rows.push([['⬅️ Назад', this.cb('m')]]);
    await this.put(ctx, mid, `${guide ? guide + '\n\n<b>Или кнопками:</b>\n' : ''}🧩 <b>Шаблоны</b> (${ts.length}/${sp.lim.templates})\n${ts.length ? 'Выберите шаблон:' : 'Шаблонов пока нет.'}`, kb(rows), { tl: ts.map(t => t.name) });
  }
  async screenTemplate(ctx, mid, name) {
    if (!name) return 'Меню устарело.';
    const sp = this.S(ctx.g); const t = sp.template(name); const edit = await this.can(ctx, 'templates_edit');
    const rows = [];
    if (edit) rows.push([['➕ Пункт', this.cb('af')], ['➖ Пункт', this.cb('df')]]);
    rows.push([['📤 Экспорт мне в личку', this.cb('te')]]);
    if (edit) rows.push([['📥 Заменить из файла', this.cb('ti')], ['🗑 Удалить шаблон', this.cb('tdd')]]);
    rows.push([['⬅️ К шаблонам', this.cb('tm')]]);
    await this.put(ctx, mid, sp.templateHtml(t) + `\n\nДокументов: ${sp.listDocs(t.name).length}`, kb(rows), { cur: t.name });
  }
  async newTemplate(ctx, mid) {
    await this.put(ctx, mid, '🧩 Новый шаблон — напишите название (вопрос придёт отдельным сообщением).', kb([[['✖️ Отмена', this.cb('c')]]]));
    await this.ask(ctx, 'название нового шаблона?', async (m, text) => {
      const t = this.S(ctx.g).createTemplate(text);
      await this.screenTemplate(ctx, mid, t.name);
    });
  }
  async addFieldStart(ctx, mid) {
    const tname = this.ss(ctx, mid).cur; if (!tname) return 'Меню устарело.';
    await this.put(ctx, mid, `➕ Новый пункт шаблона «${esc(tname)}» — напишите его название (по-русски, как оно будет показано).`, kb([[['✖️ Отмена', this.cb('c')]]]));
    await this.ask(ctx, 'название пункта?', async (m, text) => {
      const label = text.trim(); if (!label) throw new UserError('Название не может быть пустым.');
      this.wz.set(this.wkey(ctx), { kind: 'addfield', mid, tname, label });
      const rows = KIND_BTN.map(([k, t]) => [[t, this.cb(`afk:${k}`)]]); rows.push([['✖️ Отмена', this.cb('c')]]);
      await this.put(ctx, mid, `Пункт «${esc(label)}» — какой тип значения?`, kb(rows));
    });
  }
  async addFieldKind(ctx, mid, kind) {
    const wz = this.wz.get(this.wkey(ctx)); if (!wz || wz.kind !== 'addfield' || wz.mid !== mid) return 'Это меню другого пользователя (или оно устарело).';
    const sp = this.S(ctx.g);
    if (kind === 'one' || kind === 'many') {
      await this.put(ctx, mid, `Пункт «${esc(wz.label)}» (${KIND_RU[kind]}) — напишите допустимые значения через запятую или с новой строки (минимум 2).`, kb([[['✖️ Отмена', this.cb('c')]]]));
      return this.ask(ctx, 'допустимые значения (через запятую)?', async (m, text) => {
        const values = text.split(/[,\n;]/).map(x => x.trim()).filter(Boolean);
        const { field } = sp.addField(wz.tname, wz.label, { kind, values });
        this.wz.delete(this.wkey(ctx)); await this.screenTemplate(ctx, mid, wz.tname);
      });
    }
    sp.addField(wz.tname, wz.label, { kind }); this.wz.delete(this.wkey(ctx));
    return this.screenTemplate(ctx, mid, wz.tname);
  }
  async delFieldChoose(ctx, mid) {
    const tname = this.ss(ctx, mid).cur; const t = this.S(ctx.g).template(tname);
    if (!t.fields.length) return 'В шаблоне нет пунктов.';
    const rows = t.fields.map(f => [[`🗑 ${f.id}. ${short(f.label)}`, this.cb(`df1:${f.id}`)]]); rows.push([['⬅️ Назад', this.cb('tt:' + Math.max(0, (this.ss(ctx, mid).tl || []).indexOf(tname)))]]);
    await this.put(ctx, mid, `➖ Какой пункт удалить из «${esc(tname)}»? (значения в документах тоже исчезнут)`, kb(rows));
  }
  async delFieldDo(ctx, mid, fid) {
    const tname = this.ss(ctx, mid).cur; this.S(ctx.g).delField(tname, fid); await this.screenTemplate(ctx, mid, tname);
    return `Пункт №${fid} удалён.`;
  }
  async importTemplate(ctx, mid, tname) {
    await this.put(ctx, mid, `📥 Пришлите файл шаблона (.json) следующим сообщением${tname ? ` — он заменит «${esc(tname)}»` : ''}.`, kb([[['✖️ Отмена', this.cb('c')]]]));
    this.bot.awaitInput(ctx, async (m) => {
      try {
        const text = await this.bot.data.importScope(ctx.g, m, tname ? { kind: 'template', tname } : { kind: 'cat', cat: 'templates' }, { replace: !!tname });
        await this.screenTemplates(ctx, mid); await this.send(ctx.chat, text, undefined, { thread: ctx.thread, silentFail: true });
      } catch (e) { if (e instanceof UserError || e instanceof DocError) { await this.send(ctx.chat, `⚠️ ${esc(e.message)}`, undefined, { thread: ctx.thread, silentFail: true }); await this.screenTemplates(ctx, mid); } else throw e; }
    });
  }

  // ---------------------------------------------------------------- /templates
  templateSubs() {
    const S = g => this.docSpace(g);
    return [
      { name: 'create', usage: 'create "название"', desc: 'создать пустой шаблон', example: 'create "Досье игрока"', perm: 'templates_edit', min: 1,
        run: async (ctx, a) => { const t = S(ctx.g).createTemplate(a[0]); await this.reply(ctx, `✅ Шаблон «${esc(t.name)}» создан. Добавьте пункты: <code>/templates@${this.username} edit "${esc(t.name)}" add p "Ник"</code>`); } },
      { name: 'list', usage: 'list ["название"]', desc: 'список шаблонов (или один шаблон с его пунктами)',
        run: async (ctx, a) => {
          const s = S(ctx.g);
          if (a[0]) return this.reply(ctx, s.templateHtml(s.template(a[0])));
          const ts = s.templates();
          await this.reply(ctx, ts.length ? '🧩 <b>Шаблоны</b> (' + ts.length + '/' + s.lim.templates + ')\n' + ts.map(t => `• ${esc(t.name)} — пунктов: ${t.fields.length}, документов: ${s.listDocs(t.name).length}`).join('\n') : 'Шаблонов пока нет: /templates create "название"');
        } },
      { name: 'edit', usage: 'edit "шаблон" add p "Название" [тип]  |  edit "шаблон" del p номер', desc: 'добавить пункт или удалить пункт по номеру. Тип: text (любой), number, date, one "А" "Б" (один из списка), many "А" "Б" (несколько)',
        example: 'edit "Досье игрока" add p "Группа" type one "1" "2" "3"', perm: 'templates_edit', min: 3,
        run: async (ctx, a) => {
          const s = S(ctx.g); const act = a[1].toLowerCase(); let rest = a.slice(2);
          if (rest[0] && /^(p|пункт)$/i.test(rest[0])) rest = rest.slice(1);
          if (act === 'add') {
            if (!rest.length) throw new UserError('Укажите название пункта.');
            const { template, field } = s.addField(a[0], rest[0], s.parseType(rest.slice(1)));
            return this.reply(ctx, `✅ Пункт №${field.id} «${esc(field.label)}» добавлен.\n\n${s.templateHtml(template)}`);
          }
          if (act === 'del') {
            if (!rest.length) throw new UserError('Укажите номер пункта.');
            const { template, field } = s.delField(a[0], rest[0]);
            return this.reply(ctx, `🗑 Пункт №${field.id} «${esc(field.label)}» удалён (номера остальных не меняются).\n\n${s.templateHtml(template)}`);
          }
          throw new UserError('Действие: add или del.');
        } },
      { name: 'del', usage: 'del "шаблон"', desc: 'удалить шаблон (документы остаются)', perm: 'templates_edit', min: 1,
        run: async (ctx, a) => { const t = S(ctx.g).deleteTemplate(a[0]); await this.reply(ctx, `🗑 Шаблон «${esc(t.name)}» удалён. Документы сохранены в папке docs.`); } },
      { name: 'export', usage: 'export "шаблон"', desc: 'прислать шаблон файлом вам в личку', perm: 'docs_view', min: 1,
        run: async (ctx, a) => this.reply(ctx, await this.data.exportScope(ctx.g, ctx.user, { kind: 'template', tname: a[0] })) },
      { name: 'import', usage: 'import "шаблон" [replace]  (+ приложите .json или ответьте на файл)', desc: 'загрузить шаблон из файла; replace — заменить существующий', perm: 'templates_edit', min: 1,
        run: async (ctx, a) => this.reply(ctx, await this.data.importScope(ctx.g, ctx.m, { kind: 'template', tname: a[0] }, { replace: /^replace$/i.test(a[1] || '') })) },
    ];
  }

  // ---------------------------------------------------------------- /docs
  docSubs() {
    const S = g => this.docSpace(g);
    const view = async (ctx, ref, tname) => { const s = S(ctx.g); return this.reply(ctx, s.viewHtml(s.loadDoc(s.findDoc(ref, tname)))); };
    const queryCmd = async (ctx, tname, whereTok, showIds) => {
      const s = S(ctx.g); const r = s.query(tname, { where: DocSpace.parseWhere(whereTok), show: showIds });
      return this.reply(ctx, s.queryHtml(r));
    };
    return [
      { name: 'create', usage: 'create "шаблон" "документ"', desc: 'создать пустой документ по шаблону', example: 'create "Досье игрока" "Иван"', perm: 'docs_edit', min: 2,
        run: async (ctx, a) => { const h = S(ctx.g).createDoc(a[0], a[1]); await this.reply(ctx, `✅ Документ «${esc(h.doc.name)}» создан по шаблону «${esc(h.tpl.name)}».\nЗаполнить: <code>/docs@${this.username} edit "${esc(h.doc.name)}" all ...</code> или <code>1:"значение"</code>`); } },
      { name: 'del', usage: 'del "документ"', desc: 'удалить документ (можно «шаблон/документ»)', perm: 'docs_edit', min: 1,
        run: async (ctx, a) => { const h = S(ctx.g).deleteDoc(a[0]); await this.reply(ctx, `🗑 Документ «${esc(h.name)}» (${esc(h.template)}) удалён.`); } },
      { name: 'edit', usage: 'edit "документ" 1:"значение" 2:"значение"  |  edit "документ" all "знач1" "знач2" ...', desc: 'изменить отдельные пункты по номеру или заполнить все по порядку (- пропустить пункт, null — очистить)',
        example: 'edit "Иван" 1:"Иван Иванов" 2:"1"', perm: 'docs_edit', min: 2,
        run: async (ctx, a) => {
          const s = S(ctx.g);
          if (a[1].toLowerCase() === 'all') { const h = s.setAll(a[0], a.slice(2)); return this.reply(ctx, '✅ Заполнено.\n' + s.viewHtml(h)); }
          const pairs = a.slice(1).map(t => { const m = /^(\d+):([\s\S]*)$/.exec(t); if (!m) throw new UserError(`Не понял «${t}». Формат: номер:"значение".`); return { id: m[1], raw: m[2] }; });
          const h = s.setValues(a[0], pairs); await this.reply(ctx, '✅ Сохранено.\n' + s.viewHtml(h));
        } },
      { name: 'view', usage: 'view "документ"  |  view dir  |  view mean номер "шаблон"', desc: 'показать документ; dir — проводник по папкам кнопками; mean — все значения одного пункта по шаблону',
        perm: 'docs_view', min: 1,
        run: async (ctx, a) => {
          if (a[0].toLowerCase() === 'dir' && a.length === 1) return this.explorer.open(ctx);
          if (a[0].toLowerCase() === 'mean') { if (a.length < 3) throw new UserError('Формат: view mean номер "шаблон"'); return queryCmd(ctx, a[2], [], [a[1]]); }
          return view(ctx, a[0]);
        } },
      { name: 'dir', usage: 'dir', desc: 'проводник по документам (кнопки), корень — все шаблоны', perm: 'docs_view', run: async ctx => this.explorer.open(ctx) },
      { name: 'search', usage: 'search "шаблон" "значение"  |  search "значение"', desc: 'найти документ, где в любом пункте встречается значение; без шаблона — по всем', perm: 'docs_view', min: 1,
        run: async (ctx, a) => {
          const s = S(ctx.g); const tnames = a.length >= 2 ? [a[0]] : s.templateNames(); const value = a.length >= 2 ? a[1] : a[0];
          const hits = []; for (const t of tnames) for (const r of s.query(t, { where: [{ id: '*', op: '~', value }] }).rows) hits.push({ t: r.template, n: r.name });
          if (!hits.length) return this.reply(ctx, `Ничего не найдено по «${esc(value)}».`);
          if (hits.length === 1) return view(ctx, hits[0].n, hits[0].t);
          const shown = hits.slice(0, 20);
          const r = await this.reply(ctx, `🔎 Найдено ${hits.length}. Выберите документ:`, kb(shown.map((h, i) => [[`📄 ${h.t} / ${h.n}`.slice(0, 40), `f:${this.name}:s:${i}`]])));
          if (r) this.explorer.setSess(ctx.chat, r.message_id, { sr: shown });
        } },
      { name: 'list', usage: 'list "шаблон" [where 2=значение 3~текст ...] [show 1 3]', desc: 'универсальный запрос: фильтр where (= равно, ~ содержит, *~ в любом пункте) и колонки show. Без where/show — имена документов шаблона',
        example: 'list "Досье игрока" where 2=1 show 1', perm: 'docs_view', min: 1,
        run: async (ctx, a) => {
          const wi = a.findIndex(x => /^where$/i.test(x)), si = a.findIndex(x => /^show$/i.test(x));
          const end = (i, other) => (other > i ? other : a.length);
          const where = wi >= 0 ? a.slice(wi + 1, end(wi, si)) : []; const show = si >= 0 ? a.slice(si + 1, end(si, wi)) : [];
          return queryCmd(ctx, a[0], where, show);
        } },
      { name: 'find', usage: 'find "шаблон" номер "значение"', desc: 'названия документов, где пункт равен значению', perm: 'docs_view', min: 3,
        run: async (ctx, a) => queryCmd(ctx, a[0], [`${a[1]}=${a.slice(2).join(' ')}`], []) },
      { name: 'get', usage: 'get "шаблон" номер "значение" номер2', desc: 'значение пункта номер2 во всех документах, где пункт номер равен значению', example: 'get "Досье игрока" 2 "1" 1', perm: 'docs_view', min: 4,
        run: async (ctx, a) => queryCmd(ctx, a[0], [`${a[1]}=${a.slice(2, -1).join(' ')}`], [a[a.length - 1]]) },
    ];
  }
}

module.exports = Documents;
