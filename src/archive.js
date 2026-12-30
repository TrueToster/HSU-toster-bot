'use strict';
// Минимальный tar.gz без зависимостей (zlib встроен в Node). Пишет ustar (+pax для длинных/UTF-8 путей), читает ustar и pax.
const zlib = require('zlib');

const pad512 = n => (512 - (n % 512)) % 512;
const octal = (n, len) => Buffer.from(n.toString(8).padStart(len - 1, '0') + '\0', 'ascii');

function header(name, size, type) {
  const h = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(h, 0, 0, 100);
  octal(0o644, 8).copy(h, 100); octal(0, 8).copy(h, 108); octal(0, 8).copy(h, 116);
  octal(size, 12).copy(h, 124); octal(Math.floor(Date.now() / 1000), 12).copy(h, 136);
  h.fill(0x20, 148, 156); h[156] = type.charCodeAt(0);
  Buffer.from('ustar\0' + '00', 'ascii').copy(h, 257);
  let sum = 0; for (const b of h) sum += b;
  Buffer.from(sum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(h, 148);
  return h;
}

function pack(files) {            // files: [{ path, data: Buffer }]
  const parts = [];
  for (const f of files) {
    const nameBytes = Buffer.byteLength(f.path, 'utf8');
    let short = f.path;
    if (nameBytes > 99 || /[^\x20-\x7e]/.test(f.path)) {
      const rec = ` path=${f.path}\n`;           // pax: "<длина> path=<путь>\n", длина включает само число
      let len = Buffer.byteLength(rec) + 1; while (String(len).length + Buffer.byteLength(rec) !== len) len = String(len).length + Buffer.byteLength(rec);
      const body = Buffer.from(`${len}${rec}`, 'utf8');
      parts.push(header('PaxHeader', body.length, 'x'), body, Buffer.alloc(pad512(body.length)));
      short = 'file' + parts.length;
    }
    parts.push(header(short, f.data.length, '0'), f.data, Buffer.alloc(pad512(f.data.length)));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

// Безопасный путь внутри архива: без «..», абсолютных путей и обратных слэшей
function safePath(p) {
  if (!p || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return null;
  const parts = p.split('/').filter(x => x !== '' && x !== '.');
  if (!parts.length || parts.includes('..')) return null;
  return parts.join('/');
}

function unpack(buf, { maxFiles = 3000, maxTotal = 50 * 1024 * 1024 } = {}) {
  const tar = zlib.gunzipSync(buf, { maxOutputLength: maxTotal + 1024 * 1024 });
  const files = []; let off = 0, total = 0, paxPath = null;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const type = String.fromCharCode(h[156] || 48);
    const size = parseInt(h.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('Повреждённый архив');
    let name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    if (prefix) name = prefix + '/' + name;
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + size + pad512(size);
    if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8')); paxPath = m ? m[1] : null; continue;
    }
    if (type !== '0' && type !== '\0') { paxPath = null; continue; }   // каталоги, ссылки и пр. пропускаем
    const p = safePath(paxPath || name); paxPath = null;
    if (!p) throw new Error('Небезопасный путь в архиве: ' + (paxPath || name));
    total += size; if (total > maxTotal || files.length >= maxFiles) throw new Error('Архив слишком большой');
    files.push({ path: p, data: Buffer.from(data) });
  }
  return files;
}

module.exports = { pack, unpack, safePath };
