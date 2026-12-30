'use strict';
// Секреты (токены доступа к git-репозиториям) — вне JSON группы, чтобы они не попадали в /debug dump, экспорт и бэкап.
// Файл <DATA>/secrets/<id группы>.json с правами 600.
const fs = require('fs');
const path = require('path');

class Secrets {
  constructor(dataRoot) { this.dir = path.join(dataRoot, 'secrets'); }
  _file(gid) { return path.join(this.dir, `${gid}.json`); }
  _read(gid) { try { return JSON.parse(fs.readFileSync(this._file(gid), 'utf8')); } catch { return {}; } }
  get(gid, id) { return this._read(gid)[id] || null; }
  set(gid, id, token) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const all = this._read(gid); all[id] = token;
    const tmp = this._file(gid) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 }); fs.renameSync(tmp, this._file(gid));
  }
  del(gid, id) {
    const all = this._read(gid); if (!(id in all)) return;
    delete all[id];
    if (Object.keys(all).length) { const tmp = this._file(gid) + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 }); fs.renameSync(tmp, this._file(gid)); }
    else try { fs.unlinkSync(this._file(gid)); } catch { /* ignore */ }
  }
}

module.exports = { Secrets };
