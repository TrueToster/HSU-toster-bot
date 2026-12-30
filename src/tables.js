'use strict';
// Таблицы артефактов
const fs = require('fs');

const FE0F = /\ufe0f/g;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].length));
const lpad = (s, n) => ' '.repeat(Math.max(0, n - [...String(s)].length)) + s;

class Catalog {
  constructor(cfg) {
    this.types = cfg.artifact_types.map(t => ({ ...t }));
    this.byName = new Map(this.types.map(t => [t.name.toLowerCase(), t]));
    this.byEmoji = new Map(this.types.map(t => [t.emoji, t]));
    this.aliases = new Map(Object.entries(cfg.type_aliases || {}).map(([k, v]) => [k.toLowerCase(), v]));
    this.tones = cfg.tones.map(t => ({ ...t }));
    this.toneByToken = new Map();
    for (const t of this.tones) {
      for (const tok of [t.emoji, ...(t.aliases || [])]) this.toneByToken.set(tok.replace(FE0F, ''), t.name);
      this.toneByToken.set(t.name.toLowerCase(), t.name);
    }
    this.toneEmoji = new Map(this.tones.map(t => [t.name, t.emoji]));
    this.iconMap = new Map(Object.entries(cfg.icon_map || {}).filter(([, v]) => Array.isArray(v) && v.length === 2));
    const toks = [...this.byEmoji.keys(), ...this.toneByToken.keys()].filter(t => /[^\x00-\x7f]/.test(t) && !/^\p{L}/u.test(t)).sort((a, b) => b.length - a.length);
    this.emojiRe = toks.length ? new RegExp('(' + toks.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'g') : null;
  }
  typeByName(name) {
    if (!name) return null;
    let n = name.trim().toLowerCase();
    n = (this.aliases.get(n) || n).toLowerCase();
    return this.byName.get(n) || null;
  }
  typeToken(tok) { tok = tok.replace(FE0F, ''); return this.byEmoji.get(tok) || this.typeByName(tok); }
  moduleName(typeName, idx) {
    const t = this.byName.get(typeName.toLowerCase());
    return t && idx && idx >= 1 && idx <= t.modules.length ? t.modules[idx - 1] : '?';
  }
  typeEmoji(name) { const t = this.byName.get(name.toLowerCase()); return t ? t.emoji : '⬜'; }
  spaced(text) { text = text.replace(FE0F, ''); return this.emojiRe ? text.replace(this.emojiRe, ' $1 ') : text; }
}

const itemKey = it => JSON.stringify([it.type, it.level, it.percent, it.tone || null, it.module || 0]);
function mergeItem(items, nw) {
  const k = itemKey(nw);
  for (const it of items) if (itemKey(it) === k) { it.count += nw.count; return it; }
  items.push(nw); return nw;
}

function toInt(tok) {
  tok = tok.trim().replace(/^[xX×*]+/, '').replace(/%+$/, '').replace(/^\++/, '');
  if (!/^\d+$/.test(tok)) throw new Error(`«${tok}» — не число`);
  return parseInt(tok, 10);
}

function parseAdd(body, cat) {
  const toks = cat.spaced(body).split(/\s+/).filter(Boolean);
  if (toks.length < 3) throw new Error('нужно: +Ур Цвет Процент [Кол-во] [Тон Модуль]');
  const level = toInt(toks[0]);
  const t = cat.typeToken(toks[1]);
  if (!t) throw new Error(`неизвестный цвет/тип «${toks[1]}»`);
  const percent = toInt(toks[2]);
  if (!(level >= 1 && level <= 99)) throw new Error('уровень вне диапазона 1–99');
  if (!(percent >= 1 && percent <= 9999)) throw new Error('процент вне диапазона');
  let count = 1, tone = null, module = 0, seenCount = false, seenModule = false;
  for (const tok of toks.slice(3)) {
    const tn = cat.toneByToken.get(tok.replace(FE0F, '')) || cat.toneByToken.get(tok.toLowerCase());
    if (tn) { if (tone) throw new Error('тон улучшения указан дважды'); tone = tn; }
    else if (/^[xX×*]?\d+$/.test(tok)) {
      const n = toInt(tok);
      if (tone === null) { if (seenCount) throw new Error(`лишнее число «${tok}»`); count = n; seenCount = true; }
      else { if (seenModule) throw new Error(`лишнее число «${tok}»`); module = n; seenModule = true; }
    } else throw new Error(`не понял «${tok}»`);
  }
  if (count < 1 || count > 9999) throw new Error('количество вне диапазона');
  if (module && !tone) throw new Error('номер модуля без значка улучшения');
  if (module && module > t.modules.length) throw new Error(`у типа «${t.name}» нет модуля №${module} (есть 1–${t.modules.length})`);
  return { type: t.name, level, percent, count, tone, module };
}

function parseEditText(text, cat) {
  const ops = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    try {
      if (line[0] === '+') ops.push(['add', parseAdd(line.slice(1), cat), line]);
      else if ('-−–'.includes(line[0])) {
        const toks = line.slice(1).split(/\s+/).filter(Boolean);
        if (!toks.length || toks.length > 2) throw new Error('нужно: -№ [Кол-во]');
        const idx = toInt(toks[0]); const cnt = toks.length === 2 ? toInt(toks[1]) : 1;
        if (cnt < 1) throw new Error('количество должно быть ≥ 1');
        ops.push(['sub', idx, cnt, line]);
      } else throw new Error('строка должна начинаться с + или -');
    } catch (e) { ops.push(['err', line, e.message]); }
  }
  return ops;
}

function describe(it, cat) {
  let s = `${cat.typeEmoji(it.type)} ${it.type} ур.${it.level} ${it.percent}%`;
  if (it.tone) s += ` ${cat.toneEmoji.get(it.tone) || '▫️'} ${cat.moduleName(it.type, it.module || 0)}`;
  return s;
}

function applyOps(items, ops, cat) {
  const snapshot = items.slice(); const report = []; let changed = 0;
  for (const op of ops) if (op[0] === 'err') report.push(`⚠️ «${op[1]}»: ${op[2]}`);
  for (const op of ops) {
    if (op[0] !== 'sub') continue;
    const [, idx, cnt, line] = op;
    if (!(idx >= 1 && idx <= snapshot.length)) { report.push(`⚠️ «${line}»: элемента №${idx} нет`); continue; }
    const it = snapshot[idx - 1]; const take = Math.min(cnt, it.count);
    it.count -= take; changed++; report.push(`➖ №${idx} −${take}`);
  }
  const kept = items.filter(i => i.count > 0); items.length = 0; items.push(...kept);
  for (const op of ops) {
    if (op[0] !== 'add') continue;
    mergeItem(items, { ...op[1] }); changed++; report.push(`➕ ${describe(op[1], cat)} ×${op[1].count}`);
  }
  return [report, changed];
}

function summary(items, cat) {
  const total = items.reduce((a, i) => a + i.count, 0);
  if (!total) return 'Всего: 0';
  const parts = [];
  for (const t of cat.types) { const n = items.filter(i => i.type === t.name).reduce((a, i) => a + i.count, 0); if (n) parts.push(`${t.emoji} ${n}`); }
  return `Всего: ${total}  (${parts.join('  ')})`;
}

function chunks(lines, limit = 3500) {
  const out = []; let cur = [], size = 0;
  for (const ln of lines) {
    if (size + ln.length + 1 > limit && cur.length) { out.push(cur); cur = []; size = 0; }
    cur.push(ln); size += ln.length + 1;
  }
  if (cur.length) out.push(cur);
  return out;
}

function csvLines(items, cat) {
  const lines = ['№;Тип;Уровень;Процент;Кол-во;Тон;Модуль'];
  items.forEach((it, n) => lines.push([n + 1, it.type, it.level, it.percent, it.count, it.tone || '', it.tone ? cat.moduleName(it.type, it.module || 0) : ''].join(';')));
  return lines;
}

function renderTable(name, fmt, items, cat) {
  const head = `<b>${esc(name)}</b>`; const foot = esc(summary(items, cat));
  if (!items.length) return [`${head}\n\n<i>Таблица пуста.</i>`];
  let body;
  if (fmt === 'list') {
    const lines = items.map((it, n) => {
      let s = `${n + 1}. ${cat.typeEmoji(it.type)} ${it.type} · ур.${it.level} · ${it.percent}% · ×${it.count}`;
      if (it.tone) s += ` · ${cat.toneEmoji.get(it.tone) || '▫️'} ${cat.moduleName(it.type, it.module || 0)}`;
      return esc(s);
    });
    body = chunks(lines).map(c => c.join('\n'));
  } else if (fmt === 'csv') {
    body = chunks(csvLines(items, cat)).map(c => `<pre>${esc(c.join('\n'))}</pre>`);
  } else {
    const w = Math.max(3, ...items.map(i => [...i.type].length));
    const lines = [`${lpad('№', 3)}     ${pad('Тип', w)} ${lpad('Ур', 3)} ${lpad('%', 5)} ${lpad('Кол', 4)}  Улучшение`];
    items.forEach((it, n) => {
      const q = it.tone ? `${cat.toneEmoji.get(it.tone) || '▫️'} ${cat.moduleName(it.type, it.module || 0)}` : '';
      lines.push(`${lpad(n + 1, 3)}  ${cat.typeEmoji(it.type)} ${pad(it.type, w)} ${lpad(it.level, 3)} ${lpad(it.percent + '%', 5)} ${lpad(it.count, 4)}  ${q}`);
    });
    body = chunks(lines).map(c => `<pre>${esc(c.join('\n'))}</pre>`);
  }
  body[0] = head + '\n' + body[0];
  body[body.length - 1] += '\n' + foot;
  return body;
}

function toCsvText(items, cat) { return '\ufeff' + csvLines(items, cat).join('\r\n') + '\r\n'; }

// минимальный CSV-парсер с разделителем ';' и кавычками
function parseCsv(text) {
  text = text.replace(/^\ufeff/, '');
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ';') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter(r => r.length > 1 || r[0]).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

function itemsFromModelCsv(file, cat) {
  const items = [], incomplete = [], warns = [];
  for (const row of parseCsv(fs.readFileSync(file, 'utf8'))) {
    const fname = row['Имя файла'] || '?'; const status = (row['Статус'] || '').trim();
    const t = cat.typeByName(row['Тип']);
    const pct = (row['Процент'] || '').replace(/\D/g, ''), lvl = (row['Уровень'] || '').replace(/\D/g, '');
    const hasQ = (row['Улучшение'] || '').trim() === 'Есть';
    let tone = hasQ ? cat.toneByToken.get((row['Тон'] || '').trim().toLowerCase()) || null : null;
    let reason = null;
    if (status.startsWith('НЕПОЛНАЯ')) reason = status.slice(10, 130).trim() || 'неполные данные';
    else if (!t) reason = `не определён тип (${row['Тип'] || '?'})`;
    else if (!pct || !lvl) reason = `не распознан ${!pct ? 'процент' : 'уровень'}`;
    if (reason) {
      incomplete.push({ file: fname, reason, type: t ? t.name : null, percent: pct ? parseInt(pct, 10) : null,
        level: lvl ? parseInt(lvl, 10) : null, tone, has_quantum: hasQ });
      continue;
    }
    const it = { type: t.name, level: parseInt(lvl, 10), percent: parseInt(pct, 10), count: 1, tone: null, module: 0 };
    if (hasQ) {
      if (!tone) { tone = cat.tones[0].name; warns.push([fname, 'тон улучшения не определён']); }
      it.tone = tone;
      const raw = (row['Модуль'] || '').trim().replace(/[_-]\d+$/, '');
      const mapped = cat.iconMap.get(raw);
      if (mapped && mapped[0].toLowerCase() === t.name.toLowerCase()) it.module = parseInt(mapped[1], 10);
      else warns.push([fname, 'модуль не определён' + (raw && raw !== 'Неизвестно' ? ` (иконка ${raw})` : '')]);
    } else if (status.startsWith('ПРОВЕРИТЬ')) warns.push([fname, status.slice(10, 130)]);
    mergeItem(items, it);
  }
  return [items, incomplete, warns];
}

module.exports = { Catalog, parseAdd, mergeItem, itemKey, parseEditText, applyOps, describe, summary, renderTable, toCsvText, itemsFromModelCsv, esc };
