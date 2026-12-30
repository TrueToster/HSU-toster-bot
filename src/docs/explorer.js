'use strict';
// «Проводник» по документам группы на inline-кнопках: корень (папки-шаблоны) -> документы шаблона -> документ.
// Общий для обоих вариантов интерфейса. Состояние экрана (списки имён) хранится в памяти по сообщению: так на кнопках короткие id,
// а список, который видел пользователь, не «съезжает» от чужих правок. callback_data: f:<feature>:x:<код>.
const { esc } = require('./engine');

const kb = rows => ({ inline_keyboard: rows.map(r => r.map(([text, callback_data]) => ({ text, callback_data }))) });
const short = (s, n = 28) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s);
const PAGE = 10;

class Explorer {
  // hooks: { rootRows(ctx, sess), folderRows(ctx, tname, sess), docRows(ctx, h, sess) } -> дополнительные ряды кнопок (вариант B)
  constructor(feature, hooks = {}) { this.f = feature; this.hooks = hooks; this.sessions = new Map(); }
  cb(code) { return `f:${this.f.name}:x:${code}`; }
  key(chat, mid) { return `${chat}:${mid}`; }
  setSess(chat, mid, s) {
    this.sessions.set(this.key(chat, mid), { ...s, ts: Date.now() });
    if (this.sessions.size > 300) { const old = [...this.sessions.entries()].sort((a, b) => a[1].ts - b[1].ts).slice(0, 100); for (const [k] of old) this.sessions.delete(k); }
  }
  getSess(chat, mid) { const s = this.sessions.get(this.key(chat, mid)); return s && Date.now() - s.ts < 2 * 3600 * 1000 ? s : null; }
  space(g) { return this.f.docSpace(g); }

  // ---- экраны (возвращают { text, markup, sess })
  async rootScreen(ctx) {
    const s = this.space(ctx.g); const names = s.templateNames();
    for (const fo of s.docFolders()) if (!names.some(n => n.toLowerCase() === fo.toLowerCase())) names.push(fo);   // папки удалённых шаблонов
    const sess = { t: names }; const rows = [];
    const btns = names.map((n, i) => [`🗂 ${short(n)} (${fsList(s, n).length})`, this.cb(`t:${i}`)]);
    for (let i = 0; i < btns.length; i += 2) rows.push(btns.slice(i, i + 2));
    if (this.hooks.rootRows) rows.push(...await this.hooks.rootRows(ctx, sess));
    return { text: `🗂 <b>Документы</b> — корень\n${names.length ? 'Выберите папку (шаблон):' : 'Папок пока нет — сначала создайте шаблон.'}`, markup: kb(rows), sess };
  }
  async folderScreen(ctx, sess0, ti, page = 0) {
    const s = this.space(ctx.g); const tname = sess0.t[ti];
    if (tname === undefined) return null;
    let docs = []; try { docs = fsList(s, tname); } catch { docs = []; }
    const pages = Math.max(1, Math.ceil(docs.length / PAGE)); page = Math.min(Math.max(0, page), pages - 1);
    const sess = { t: sess0.t, ti, d: docs, page };
    const rows = []; const slice = docs.slice(page * PAGE, page * PAGE + PAGE);
    const btns = slice.map((n, i) => [`📄 ${short(n)}`, this.cb(`d:${page * PAGE + i}`)]);
    for (let i = 0; i < btns.length; i += 2) rows.push(btns.slice(i, i + 2));
    if (pages > 1) rows.push([['◀️', this.cb(`p:${page - 1}`)], [`${page + 1}/${pages}`, this.cb('n')], ['▶️', this.cb(`p:${page + 1}`)]]);
    if (this.hooks.folderRows) rows.push(...await this.hooks.folderRows(ctx, tname, sess));
    rows.push([['⬆️ В корень', this.cb('r')]]);
    return { text: `🗂 <b>${esc(tname)}</b> — документов: ${docs.length}`, markup: kb(rows), sess };
  }
  async docScreen(ctx, sess0, di) {
    const s = this.space(ctx.g); const name = sess0.d && sess0.d[di]; if (name === undefined) return null;
    const tname = sess0.t[sess0.ti]; let h;
    try { h = s.loadDoc(s.findDoc(name, tname)); } catch (e) { return { text: `⚠️ ${esc(e.message)}`, markup: kb([[['⬆️ К папке', this.cb(`t:${sess0.ti}`)]]]), sess: sess0 }; }
    const sess = { ...sess0, di };
    const rows = [];
    if (this.hooks.docRows) rows.push(...await this.hooks.docRows(ctx, h, sess));
    rows.push([['⬆️ К папке', this.cb(`t:${sess0.ti}`)], ['🏠 В корень', this.cb('r')]]);
    let text = s.viewHtml(h); if (text.length > 3900) text = text.slice(0, 3900) + '…';
    return { text, markup: kb(rows), sess };
  }

  // ---- вывод на экран
  async show(ctx, screen, mid) {
    if (!screen) return 'Меню устарело, откройте заново.';
    if (mid) { await this.f.bot.edit(ctx.chat, mid, screen.text, screen.markup); this.setSess(ctx.chat, mid, { ...(this.getSess(ctx.chat, mid) && { q: this.getSess(ctx.chat, mid).q, tl: this.getSess(ctx.chat, mid).tl }), ...screen.sess }); }
    else { const r = await this.f.bot.send(ctx.chat, screen.text, screen.markup, { thread: ctx.thread, replyTo: ctx.m && ctx.m.message_id, silentFail: true }); if (r) this.setSess(ctx.chat, r.message_id, screen.sess); }
  }
  async open(ctx) { return this.show(ctx, await this.rootScreen(ctx), null); }
  // callback "x:<код>"
  async onCallback(cq, g, rest, ctx) {
    const [, code, a1] = /^x:([a-z]+)(?::(\d+))?$/.exec(rest) || [];
    if (!code || code === 'n') return;
    const mid = cq.message.message_id; const c = { ...ctx, g };
    if (code === 'r') return this.show(c, await this.rootScreen(c), mid);
    const sess = this.getSess(ctx.chat, mid); if (!sess) return 'Меню устарело, откройте заново.';
    if (code === 't') return this.show(c, await this.folderScreen(c, sess, +a1, 0), mid);
    if (code === 'p') return this.show(c, await this.folderScreen(c, sess, sess.ti, +a1), mid);
    if (code === 'd') return this.show(c, await this.docScreen(c, sess, +a1), mid);
  }
}

function fsList(space, tname) {          // документы шаблона или «осиротевшей» папки
  const fs = require('fs'); const path = require('path');
  const d = path.join(space.ddir, tname);
  return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => path.basename(f, '.json')).sort((a, b) => a.localeCompare(b, 'ru')) : [];
}

module.exports = { Explorer, kb, short };
