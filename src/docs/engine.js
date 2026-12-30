'use strict';
// Движок шаблонов и документов группы. Работает с папкой группы: <root>/templates/<шаблон>.json, <root>/docs/<шаблон>/<документ>.json.
// Ключи значений в документе — числовые id пунктов шаблона ("1","2",...). id не переиспользуются (next_id в шаблоне).
const fs = require('fs');
const path = require('path');

class DocError extends Error {}

const KINDS = ['text', 'number', 'date', 'one', 'many'];
const KIND_RU = { text: 'текст', number: 'число', date: 'дата', one: 'один из списка', many: 'несколько из списка' };
const KIND_ALIASES = {
  text: 'text', текст: 'text', any: 'text', любой: 'text',
  number: 'number', число: 'number', num: 'number', int: 'number',
  date: 'date', дата: 'date',
  one: 'one', list: 'one', один: 'one', список: 'one', выбор: 'one', enum: 'one',
  many: 'many', multi: 'many', несколько: 'many', мульти: 'many',
};
const DEFAULT_LIMITS = { templates: 5, fields: 30, docs: 500, valueLen: 500, nameLen: 40, choices: 20 };
const BAD_NAME = /[\\/:*?"<>|\x00-\x1f]/;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const key = s => String(s).normalize('NFC').toLowerCase();

function checkName(name, what, max) {
  const n = String(name == null ? '' : name).normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!n) throw new DocError(`${what}: имя не может быть пустым.`);
  if ([...n].length > max) throw new DocError(`${what}: не длиннее ${max} символов.`);
  if (BAD_NAME.test(n)) throw new DocError(`${what}: нельзя использовать символы \\ / : * ? " < > |`);
  if (n.startsWith('.')) throw new DocError(`${what}: имя не может начинаться с точки.`);
  if (/[. ]$/.test(n)) throw new DocError(`${what}: имя не может заканчиваться точкой.`);
  return n;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8'); fs.renameSync(tmp, file);
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

// ---- значения
function parseDate(raw) {
  let m = /^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/.exec(raw);
  let d, mo, y;
  if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${String(d).padStart(2, '0')}.${String(mo).padStart(2, '0')}.${y}`;
}

class DocSpace {
  constructor(root, limits = {}) {
    this.root = root; this.lim = { ...DEFAULT_LIMITS, ...limits };
    this.tdir = path.join(root, 'templates'); this.ddir = path.join(root, 'docs');
  }
  ensure() { fs.mkdirSync(this.tdir, { recursive: true }); fs.mkdirSync(this.ddir, { recursive: true }); }

  // ---------- шаблоны
  templates() {
    if (!fs.existsSync(this.tdir)) return [];
    const out = [];
    for (const f of fs.readdirSync(this.tdir).filter(x => x.endsWith('.json'))) {
      try { const t = readJson(path.join(this.tdir, f)); if (t && t.name && Array.isArray(t.fields)) out.push(t); } catch { /* битый файл пропускаем */ }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }
  templateNames() { return this.templates().map(t => t.name); }
  findTemplate(name) {
    const k = key(String(name || '').trim());
    return this.templates().find(t => key(t.name) === k) || null;
  }
  template(name) {
    const t = this.findTemplate(name);
    if (!t) {
      const names = this.templateNames();
      throw new DocError(`Нет шаблона «${name}».` + (names.length ? ` Есть: ${names.map(n => '«' + n + '»').join(', ')}.` : ' Шаблонов пока нет.'));
    }
    return t;
  }
  _saveTemplate(t) { writeAtomic(path.join(this.tdir, t.name + '.json'), JSON.stringify(t, null, 1)); }

  createTemplate(name) {
    const n = checkName(name, 'Название шаблона', this.lim.nameLen);
    if (this.findTemplate(n)) throw new DocError(`Шаблон «${n}» уже существует.`);
    if (this.templates().length >= this.lim.templates) throw new DocError(`Лимит шаблонов на группу — ${this.lim.templates}. Удалите ненужный.`);
    const t = { schema: 1, name: n, next_id: 1, fields: [] };
    this._saveTemplate(t); fs.mkdirSync(path.join(this.ddir, n), { recursive: true });
    return t;
  }
  parseType(tokens) {
    // ['one','A','B'] | ['text'] | [] -> { kind, values? }; слово «type» в начале необязательно
    let a = [...tokens]; if (a.length && /^type$/i.test(a[0])) a.shift();
    if (!a.length) return { kind: 'text' };
    const kind = KIND_ALIASES[String(a[0]).toLowerCase()];
    if (!kind) throw new DocError(`Неизвестный тип «${a[0]}». Доступно: text (любой текст), number (число), date (дата), one "А" "Б" (один из списка), many "А" "Б" (несколько из списка).`);
    const vals = a.slice(1).flatMap(x => (kind === 'one' || kind === 'many') && !/[",]/.test(x) ? [x] : String(x).split(',')).map(x => x.trim()).filter(Boolean);
    if (kind === 'one' || kind === 'many') return this.checkType({ kind, values: vals });
    if (vals.length) throw new DocError(`Для типа «${kind}» значения списка не нужны.`);
    return { kind };
  }
  checkType(type) {
    if (!type || !KINDS.includes(type.kind)) throw new DocError('Неизвестный тип поля.');
    if (type.kind === 'one' || type.kind === 'many') {
      const vals = [...new Set((type.values || []).map(v => String(v).trim()).filter(Boolean))];
      if (vals.length < 2) throw new DocError('Для списка нужно минимум 2 значения.');
      if (vals.length > this.lim.choices) throw new DocError(`В списке не больше ${this.lim.choices} значений.`);
      if (vals.some(v => [...v].length > this.lim.nameLen)) throw new DocError(`Значение списка не длиннее ${this.lim.nameLen} символов.`);
      return { kind: type.kind, values: vals };
    }
    return { kind: type.kind };
  }
  addField(tname, label, type) {
    const t = this.template(tname);
    const lab = String(label == null ? '' : label).trim().replace(/\s+/g, ' ');
    if (!lab) throw new DocError('Название пункта не может быть пустым.');
    if ([...lab].length > this.lim.nameLen) throw new DocError(`Название пункта не длиннее ${this.lim.nameLen} символов.`);
    if (t.fields.length >= this.lim.fields) throw new DocError(`В шаблоне не больше ${this.lim.fields} пунктов.`);
    const f = { id: t.next_id, label: lab, type: this.checkType(type || { kind: 'text' }) };
    t.next_id++; t.fields.push(f); this._saveTemplate(t);
    return { template: t, field: f };
  }
  delField(tname, id) {
    const t = this.template(tname);
    const i = t.fields.findIndex(f => String(f.id) === String(id));
    if (i < 0) throw new DocError(`В шаблоне «${t.name}» нет пункта №${id}. Пункты: ${t.fields.map(f => f.id).join(', ') || '—'}.`);
    const [f] = t.fields.splice(i, 1); this._saveTemplate(t);
    for (const d of this._docFiles(t.name)) {              // подчищаем значения удалённого пункта
      try { const doc = readJson(d); if (doc.values && String(f.id) in doc.values) { delete doc.values[String(f.id)]; writeAtomic(d, JSON.stringify(doc, null, 1)); } } catch { /* ignore */ }
    }
    return { template: t, field: f };
  }
  deleteTemplate(name) {            // документы остаются на диске
    const t = this.template(name);
    fs.unlinkSync(path.join(this.tdir, t.name + '.json'));
    return t;
  }
  // Проверка структуры чужого шаблона (импорт). Возвращает «чистый» шаблон.
  sanitizeTemplate(obj, nameOverride) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.fields)) throw new DocError('Это не шаблон: нет списка пунктов (fields).');
    const name = checkName(nameOverride || obj.name, 'Название шаблона', this.lim.nameLen);
    if (obj.fields.length > this.lim.fields) throw new DocError(`В шаблоне не больше ${this.lim.fields} пунктов.`);
    const seen = new Set(); const fields = []; let maxId = 0;
    for (const f of obj.fields) {
      const id = Number(f && f.id);
      if (!Number.isInteger(id) || id < 1 || seen.has(id)) throw new DocError('Некорректные номера пунктов в шаблоне.');
      seen.add(id); maxId = Math.max(maxId, id);
      const label = String((f && f.label) || '').trim().replace(/\s+/g, ' ');
      if (!label || [...label].length > this.lim.nameLen) throw new DocError(`Некорректное название пункта №${id}.`);
      fields.push({ id, label, type: this.checkType(f.type || { kind: 'text' }) });
    }
    return { schema: 1, name, next_id: Math.max(Number(obj.next_id) || 1, maxId + 1), fields };
  }
  importTemplate(obj, { name, replace = false } = {}) {
    const t = this.sanitizeTemplate(obj, name);
    const old = this.findTemplate(t.name);
    if (old && !replace) throw new DocError(`Шаблон «${old.name}» уже существует. Чтобы заменить, добавьте слово replace.`);
    if (!old && this.templates().length >= this.lim.templates) throw new DocError(`Лимит шаблонов на группу — ${this.lim.templates}.`);
    if (old) { t.name = old.name; if (old.next_id > t.next_id) t.next_id = old.next_id; }
    this._saveTemplate(t); fs.mkdirSync(path.join(this.ddir, t.name), { recursive: true });
    return t;
  }

  // ---------- документы
  _docDir(tname) { return path.join(this.ddir, tname); }
  _docFiles(tname) {
    const d = this._docDir(tname);
    return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => path.join(d, f)) : [];
  }
  docFolders() { return fs.existsSync(this.ddir) ? fs.readdirSync(this.ddir).filter(f => fs.statSync(path.join(this.ddir, f)).isDirectory()).sort((a, b) => a.localeCompare(b, 'ru')) : []; }
  listDocs(tname) {
    const t = this.template(tname);
    return this._docFiles(t.name).map(f => path.basename(f, '.json')).sort((a, b) => a.localeCompare(b, 'ru'));
  }
  // ref: «документ» или «шаблон/документ»; tname — если известен шаблон
  findDoc(ref, tname) {
    let t = tname, dn = String(ref || '').trim();
    if (!t && dn.includes('/')) { const i = dn.indexOf('/'); t = dn.slice(0, i); dn = dn.slice(i + 1); }
    const folders = t ? [this.template(t).name] : this.docFolders();
    const hits = [];
    for (const fo of folders) for (const f of this._docFiles(fo)) {
      const nm = path.basename(f, '.json');
      if (key(nm) === key(dn)) hits.push({ template: fo, name: nm, file: f });
    }
    if (!hits.length) throw new DocError(`Нет документа «${dn}»${t ? ` в шаблоне «${t}»` : ''}.`);
    if (hits.length > 1) throw new DocError(`Документ «${dn}» есть в нескольких шаблонах: ${hits.map(h => `«${h.template}/${h.name}»`).join(', ')}. Укажите как шаблон/документ.`);
    return hits[0];
  }
  loadDoc(hit) {
    const doc = readJson(hit.file); doc.values = doc.values || {};
    return { hit, doc, tpl: this.findTemplate(hit.template) };
  }
  createDoc(tname, dname) {
    const t = this.template(tname);
    const n = checkName(dname, 'Имя документа', this.lim.nameLen);
    if (this._docFiles(t.name).some(f => key(path.basename(f, '.json')) === key(n))) throw new DocError(`Документ «${n}» в шаблоне «${t.name}» уже есть.`);
    if (this._docFiles(t.name).length >= this.lim.docs) throw new DocError(`В шаблоне не больше ${this.lim.docs} документов.`);
    const now = new Date().toISOString();
    const doc = { schema: 1, template: t.name, name: n, values: {}, created: now, updated: now };
    const file = path.join(this._docDir(t.name), n + '.json');
    writeAtomic(file, JSON.stringify(doc, null, 1));
    return { hit: { template: t.name, name: n, file }, doc, tpl: t };
  }
  deleteDoc(ref, tname) {
    const hit = this.findDoc(ref, tname); fs.unlinkSync(hit.file); return hit;
  }
  _saveDoc(h) { h.doc.updated = new Date().toISOString(); writeAtomic(h.hit.file, JSON.stringify(h.doc, null, 1)); }

  // raw -> { skip:true } | { value: null | string | string[] }
  coerce(field, raw) {
    if (Array.isArray(raw)) raw = raw.join(', ');
    let s = String(raw == null ? '' : raw).trim();
    if (s === '-') return { skip: true };
    if (s.toLowerCase() === 'null' || s === '') return { value: null };
    if ([...s].length > this.lim.valueLen) throw new DocError(`Пункт «${field.label}»: значение не длиннее ${this.lim.valueLen} символов.`);
    const k = field.type.kind;
    if (k === 'text') return { value: s };
    if (k === 'number') {
      const n = s.replace(/\s/g, '').replace(',', '.');
      if (!/^-?\d+(\.\d+)?$/.test(n)) throw new DocError(`Пункт «${field.label}»: нужно число, а пришло «${s}».`);
      return { value: n };
    }
    if (k === 'date') {
      const d = parseDate(s);
      if (!d) throw new DocError(`Пункт «${field.label}»: нужна дата вида 31.12.2026, а пришло «${s}».`);
      return { value: d };
    }
    const pick = x => {
      const v = field.type.values.find(y => key(y) === key(x.trim()));
      if (!v) throw new DocError(`Пункт «${field.label}»: «${x.trim()}» не из списка. Допустимо: ${field.type.values.map(y => '«' + y + '»').join(', ')}.`);
      return v;
    };
    if (k === 'one') return { value: pick(s) };
    const parts = s.split(/[;,]/).map(x => x.trim()).filter(Boolean);
    return { value: [...new Set(parts.map(pick))] };
  }
  _need(h) { if (!h.tpl) throw new DocError(`Шаблон «${h.hit.template}» удалён — документ можно только смотреть.`); return h.tpl; }
  // pairs: [{id, raw}] — всё или ничего
  setValues(ref, pairs, tname) {
    const h = ref.doc ? ref : this.loadDoc(this.findDoc(ref, tname)); const tpl = this._need(h);
    const staged = [];
    for (const { id, raw } of pairs) {
      const f = tpl.fields.find(x => String(x.id) === String(id));
      if (!f) throw new DocError(`В шаблоне «${tpl.name}» нет пункта №${id}. Пункты: ${tpl.fields.map(x => x.id).join(', ') || '—'}.`);
      const c = this.coerce(f, raw); if (!c.skip) staged.push([f.id, c.value]);
    }
    for (const [id, v] of staged) h.doc.values[String(id)] = v;
    this._saveDoc(h); return h;
  }
  setAll(ref, raws, tname) {
    const h = ref.doc ? ref : this.loadDoc(this.findDoc(ref, tname)); const tpl = this._need(h);
    if (raws.length !== tpl.fields.length) throw new DocError(`В шаблоне «${tpl.name}» ${tpl.fields.length} пунктов, а значений передано ${raws.length}. Используйте - чтобы пропустить пункт и null — чтобы оставить пустым.`);
    return this.setValues(h, tpl.fields.map((f, i) => ({ id: f.id, raw: raws[i] })));
  }
  fmtValue(v) { return v == null || v === '' || (Array.isArray(v) && !v.length) ? null : Array.isArray(v) ? v.join(', ') : String(v); }
  viewHtml(h) {
    const { doc, tpl } = h;
    const lines = [`📄 <b>${esc(doc.name)}</b> <i>(${esc(h.hit.template)})</i>`];
    if (!tpl) { lines.push('<i>Шаблон удалён — показаны номера пунктов.</i>'); for (const [k, v] of Object.entries(doc.values)) lines.push(`<b>${esc(k)}.</b> <i>${esc(this.fmtValue(v) || '—')}</i>`); return lines.join('\n'); }
    for (const f of tpl.fields) lines.push(`<b>${f.id}. ${esc(f.label)}:</b> <i>${esc(this.fmtValue(doc.values[String(f.id)]) || '—')}</i>`);
    if (!tpl.fields.length) lines.push('<i>В шаблоне пока нет пунктов.</i>');
    return lines.join('\n');
  }
  templateHtml(t) {
    const lines = [`🧩 <b>${esc(t.name)}</b>`];
    for (const f of t.fields) lines.push(`<b>${f.id}.</b> ${esc(f.label)} — <i>${KIND_RU[f.type.kind]}</i>${f.type.values ? ': ' + f.type.values.map(esc).join(' / ') : ''}`);
    if (!t.fields.length) lines.push('<i>Пунктов пока нет.</i>');
    return lines.join('\n');
  }

  // ---------- запросы
  // where: [{ id: число | '*', op: '=' | '~', value }], show: [id]
  query(tname, { where = [], show = [] } = {}) {
    const t = this.template(tname);
    for (const w of where) if (w.id !== '*' && !t.fields.some(f => String(f.id) === String(w.id))) throw new DocError(`В шаблоне «${t.name}» нет пункта №${w.id}.`);
    for (const id of show) if (!t.fields.some(f => String(f.id) === String(id))) throw new DocError(`В шаблоне «${t.name}» нет пункта №${id}.`);
    const rows = [];
    for (const f of this._docFiles(t.name)) {
      let doc; try { doc = readJson(f); } catch { continue; }
      const vals = doc.values || {}; const name = path.basename(f, '.json');
      const ok = where.every(w => {
        const cands = w.id === '*' ? t.fields.map(x => vals[String(x.id)]) : [vals[String(w.id)]];
        const want = key(w.value);
        return cands.some(v => {
          const arr = Array.isArray(v) ? v : [v];
          return arr.some(x => x != null && (w.op === '=' ? key(x) === want : key(x).includes(want)));
        });
      });
      if (ok) rows.push({ name, template: t.name, shown: show.map(id => this.fmtValue(vals[String(id)])) });
    }
    rows.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return { template: t, rows, show: show.map(id => t.fields.find(f => String(f.id) === String(id))) };
  }
  queryHtml(r, limit = 60) {
    const head = `🔎 <b>${esc(r.template.name)}</b>: найдено ${r.rows.length}`;
    if (!r.rows.length) return head;
    const lines = r.rows.slice(0, limit).map(x => r.show.length ? `• ${esc(x.name)} — ` + x.shown.map((v, i) => `<b>${esc(r.show[i].label)}:</b> <i>${esc(v || '—')}</i>`).join('; ') : `• ${esc(x.name)}`);
    if (r.rows.length > limit) lines.push(`… и ещё ${r.rows.length - limit}`);
    return head + '\n' + lines.join('\n');
  }
  // разбор «where 2=значение 3~текст *~слово» -> [{id,op,value}]
  static parseWhere(tokens) {
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      let m = /^(\d+|\*)(=|~)([\s\S]*)$/.exec(tokens[i]);
      if (m) { out.push({ id: m[1], op: m[2], value: m[3] }); continue; }
      m = /^(\d+|\*)$/.exec(tokens[i]);
      if (m && /^(=|~)$/.test(tokens[i + 1] || '') && tokens[i + 2] !== undefined) { out.push({ id: m[1], op: tokens[i + 1], value: tokens[i + 2] }); i += 2; continue; }
      throw new DocError(`Не понял условие «${tokens[i]}». Формат: 2=значение (равно), 2~текст (содержит), *~текст (в любом пункте).`);
    }
    return out;
  }
}

module.exports = { DocSpace, DocError, KINDS, KIND_RU, DEFAULT_LIMITS, checkName, parseDate, esc };
