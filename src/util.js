'use strict';
// Общие мелочи для ядра и функций.
const crypto = require('crypto');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const userName = u => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
const newRid = () => crypto.randomBytes(4).toString('hex');
// Разбор аргументов с кавычками ("..." “...” «...»). Кавычка открывается в начале слова или после = ~ : —
// так работают и 'add "Имя"', и '2="Иван Иванов"', и '"1":"значение"'. Запятая сразу после закрывающей кавычки — разделитель.
const CLOSE = { '"': '"', '“': '”', '«': '»' };
function splitArgs(text) {
  const s = String(text || ''); const out = []; let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    let tok = ''; let quoted = false;
    while (i < s.length && !/\s/.test(s[i])) {
      const ch = s[i];
      if (CLOSE[ch] && (tok === '' || '=~:'.includes(tok[tok.length - 1])) && s.indexOf(CLOSE[ch], i + 1) > 0) {
        const j = s.indexOf(CLOSE[ch], i + 1); tok += s.slice(i + 1, j); i = j + 1; quoted = true;
        if (s[i] === ',' && (i + 1 >= s.length || /\s/.test(s[i + 1]))) i++;
      } else { tok += ch; i++; }
    }
    out.push(tok); void quoted;
  }
  return out;
}
class UserError extends Error {}
module.exports = { sleep, userName, newRid, UserError, splitArgs };
