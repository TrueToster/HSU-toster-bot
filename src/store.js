'use strict';
// JSON-хранилище. Файлы: users/<uid>.json, groups/<id>.json, settings.json.
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dir) {
    this.dir = dir; this.cache = new Map();
    fs.mkdirSync(path.join(dir, 'users'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'groups'), { recursive: true });
  }
  _load(file, def) {
    if (this.cache.has(file)) return this.cache.get(file);
    let data;
    if (fs.existsSync(file)) {
      try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch { fs.renameSync(file, file + '.broken'); data = def(); }
    } else data = def();
    this.cache.set(file, data); return data;
  }
  _save(file, data) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8');
    fs.renameSync(tmp, file);
  }
  settings() { return this._load(path.join(this.dir, 'settings.json'), () => ({ harvest: {} })); }
  saveSettings() { this._save(path.join(this.dir, 'settings.json'), this.settings()); }
  user(uid) { return this._load(path.join(this.dir, 'users', `${uid}.json`), () => ({ id: uid, model: null, debug: false, tables: [] })); }
  saveUser(uid) { this._save(path.join(this.dir, 'users', `${uid}.json`), this.user(uid)); }
  group(gid) {
    return this._load(path.join(this.dir, 'groups', `${gid}.json`), () => ({
      id: gid, title: '', type: 'group', username: null, perms: {}, birthdays: [], image: null, congrats: null,
      sent: {}, members: {}, active: true }));
  }
  saveGroup(gid) { this._save(path.join(this.dir, 'groups', `${gid}.json`), this.group(gid)); }
  groupIds() {
    return fs.readdirSync(path.join(this.dir, 'groups')).filter(f => /^-?\d+\.json$/.test(f)).map(f => Number(f.slice(0, -5)));
  }
  moveGroup(oldId, newId) {
    const g = this.group(oldId); g.id = newId;
    this.cache.delete(path.join(this.dir, 'groups', `${oldId}.json`));
    this.cache.set(path.join(this.dir, 'groups', `${newId}.json`), g);
    this._save(path.join(this.dir, 'groups', `${newId}.json`), g);
    try { fs.unlinkSync(path.join(this.dir, 'groups', `${oldId}.json`)); } catch {}
    try { fs.renameSync(path.join(this.dir, 'groups', String(oldId)), path.join(this.dir, 'groups', String(newId))); } catch {}
  }
}

module.exports = { Store };
