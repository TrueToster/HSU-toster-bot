'use strict';
// Дни рождения. Картинка — @napi-rs/canvas.
const path = require('path');
const { esc } = require('./tables');

const MONTHS = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const dim = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];

function parseDate(tok, today = new Date()) {
  const m = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/.exec(tok || '');
  if (!m) throw new Error('Дата должна быть в формате dd.mm.yyyy или dd.mm');
  const d = +m[1], mo = +m[2], y = m[3] ? +m[3] : null;
  if (!(mo >= 1 && mo <= 12)) throw new Error('Некорректный месяц');
  if (!(d >= 1 && d <= dim(y || 2000, mo))) throw new Error('Некорректный день');
  if (y !== null && !(y >= 1900 && y <= today.getFullYear())) throw new Error('Некорректный год');
  return [d, mo, y];
}

function stripQuotes(s) {
  s = (s || '').trim();
  const pairs = { '"': '"', '“': '”', '«': '»', "'": "'", '„': '“' };
  if (s.length >= 2 && pairs[s[0]] === s[s.length - 1] && s[0] in pairs) s = s.slice(1, -1).trim();
  return s;
}

const p2 = n => String(n).padStart(2, '0');
const fmtDate = r => `${p2(r.day)}.${p2(r.month)}` + (r.year ? `.${r.year}` : '');
const effectiveDay = (r, year) => (r.month === 2 && r.day === 29 && !isLeap(year) ? 28 : r.day);
// today: {year, month, day}
const dueOn = (records, d) => records.filter(r => r.month === d.month && effectiveDay(r, d.year) === d.day);
const ageOn = (r, d) => (r.year ? d.year - r.year : null);
function nextAge(r, t) {
  if (!r.year) return null;
  const passed = t.month > r.month || (t.month === r.month && t.day > effectiveDay(r, t.year));
  return t.year - r.year + (passed ? 1 : 0);
}

function mentionHtml(rec, label) {
  if (rec.uid) return `<a href="tg://user?id=${rec.uid}">${esc(label)}</a>`;
  if (rec.username) return '@' + esc(rec.username);
  return esc(rec.name || '');
}

function userRef(rec) {
  if (rec.username) return '@' + esc(rec.username);
  if (rec.uid) return `<a href="tg://user?id=${rec.uid}">${esc(rec.name || '?')}</a>`;
  return esc(rec.name || '?');
}

// Первая строка — смайлик (всегда пишет бот; по id это скрытое упоминание), дальше — поздравление.
// %user& -> @username, %age& -> возраст.
function renderGreeting(rec, d, cfg) {
  const text = rec.greeting || cfg.default_greeting;
  const age = ageOn(rec, d);
  const out = text.split(/(%user&|%age&)/).map(part => {
    if (part === '%user&') return userRef(rec);
    if (part === '%age&') return age !== null ? String(age) : '';
    return esc(part);
  }).join('');
  const head = rec.uid ? mentionHtml(rec, cfg.birthday_mention_emoji) : esc(cfg.birthday_mention_emoji);
  return head + '\n' + out.replace(/[ \t]{2,}/g, ' ');
}

const displayNick = r => (r.username ? '@' + r.username : r.name || '?');

function findRecord(g, uid, username) {
  const un = username ? username.toLowerCase() : null;
  return g.birthdays.find(r => (uid && r.uid === uid) || (un && (r.username || '').toLowerCase() === un)) || null;
}

// ---- картинка
const W = 1920;
let fontsReady = null;
function canvasLib(fontsDir) {
  const lib = require('@napi-rs/canvas');
  if (fontsReady !== fontsDir) {
    lib.GlobalFonts.registerFromPath(path.join(fontsDir, 'DejaVuSans.ttf'), 'TosterSans');
    lib.GlobalFonts.registerFromPath(path.join(fontsDir, 'DejaVuSans-Bold.ttf'), 'TosterSansBold');
    fontsReady = fontsDir;
  }
  return lib;
}

async function renderCard(records, title, bgPath, today, fontsDir) {
  const { createCanvas, loadImage } = canvasLib(fontsDir);
  const cols = Array.from({ length: 12 }, () => []);
  [...records].sort((a, b) => a.month - b.month || a.day - b.day || displayNick(a).toLowerCase().localeCompare(displayNick(b).toLowerCase()))
    .forEach(r => cols[r.month - 1].push(r));
  const maxn = Math.max(1, ...cols.map(c => c.length));
  const margin = 30, colw = Math.floor((W - 60) / 12), circ = 84, step = 132, top = 190;
  const H = Math.max(720, top + maxn * step + 40);
  const cv = createCanvas(W, H); const ctx = cv.getContext('2d');
  let drawn = false;
  if (bgPath) {
    try {
      const bg = await loadImage(bgPath);
      const s = Math.max(W / bg.width, H / bg.height); const w = bg.width * s, h = bg.height * s;
      ctx.drawImage(bg, (W - w) / 2, (H - h) / 2, w, h); drawn = true;
    } catch { /* без фона */ }
  }
  if (!drawn) {
    const gr = ctx.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, 'rgb(30,27,70)'); gr.addColorStop(1, 'rgb(55,42,110)');
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.47)'; ctx.fillRect(0, 0, W, H);
  const text = (s, x, y, font, fill, stroke) => {
    ctx.font = font; ctx.textBaseline = 'alphabetic';
    if (stroke) { ctx.lineWidth = stroke * 2; ctx.strokeStyle = '#000'; ctx.lineJoin = 'round'; ctx.strokeText(s, x, y); }
    ctx.fillStyle = fill; ctx.fillText(s, x, y);
  };
  const width = (s, font) => { ctx.font = font; return ctx.measureText(s).width; };
  const fit = (s, font, maxw) => { if (width(s, font) <= maxw) return s; while (s && width(s + '…', font) > maxw) s = s.slice(0, -1); return s + '…'; };
  const F = { title: '44px TosterSansBold', mon: '30px TosterSansBold', day: '34px TosterSansBold', nick: '20px TosterSans' };
  text(title, (W - width(title, F.title)) / 2, 28 + 44 * 0.9, F.title, '#fff', 2);
  const rr = (x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };
  for (let i = 0; i < 12; i++) {
    const x0 = margin + i * colw; const cur = i + 1 === today.month;
    ctx.fillStyle = cur ? '#ffc400' : 'rgb(70,70,110)'; rr(x0 + 6, 105, colw - 12, 50, 14); ctx.fill();
    text(MONTHS[i], x0 + (colw - width(MONTHS[i], F.mon)) / 2, 105 + 36, F.mon, cur ? '#14141e' : '#fff');
    cols[i].forEach((r, j) => {
      const cx = x0 + colw / 2, cy = top + j * step + circ / 2;
      const hot = r.month === today.month && effectiveDay(r, today.year) === today.day;
      ctx.beginPath(); ctx.arc(cx, cy, circ / 2, 0, Math.PI * 2);
      ctx.fillStyle = hot ? '#ffc400' : 'rgb(240,240,250)'; ctx.fill();
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgb(120,90,255)'; ctx.stroke();
      const ds = String(r.day);
      text(ds, cx - width(ds, F.day) / 2, cy + 12, F.day, '#19192d');
      const nick = fit(displayNick(r), F.nick, colw - 8);
      text(nick, cx - width(nick, F.nick) / 2, cy + circ / 2 + 24, F.nick, '#fff', 2);
    });
  }
  if (!records.length) { const m = 'Список пуст'; text(m, (W - width(m, F.title)) / 2, H / 2 + 40, F.title, '#fff'); }
  return cv.toBuffer('image/png');
}

module.exports = { parseDate, stripQuotes, fmtDate, effectiveDay, dueOn, ageOn, nextAge, renderGreeting, displayNick, findRecord, renderCard, mentionHtml };
