'use strict';
// Запуск моделей ap-v1 / ap-v2 как внешних процессов
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

class ModelError extends Error {}

class Semaphore {
  constructor(n) { this.n = n; this.q = []; }
  async acquire() { if (this.n > 0) { this.n--; return; } await new Promise(r => this.q.push(r)); }
  release() { const r = this.q.shift(); if (r) r(); else this.n++; }
}

function findPython(cfg) {
  if (cfg.model_python) return cfg.model_python;
  for (const c of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    try { if (spawnSync(c, ['--version']).status === 0) return c; } catch {}
  }
  return 'python3';
}

class ModelRunner {
  constructor(cfg, store) { this.cfg = cfg; this.store = store; this.sem = new Semaphore(Math.max(1, +cfg.model_concurrency)); this.py = null; }
  python() { this.py = this.py || findPython(this.cfg); return this.py; }
  names() { return Object.keys(this.cfg.models); }
  supportsHarvest(n) { return !!(this.cfg.models[n] || {}).harvest_flag; }
  harvestEnabled(n) { return !!(this.store.settings().harvest || {})[n]; }

  async run(model, shotsDir, workDir, debug) {
    const mc = this.cfg.models[model];
    if (!mc) throw new ModelError(`Неизвестная модель ${model}`);
    const script = this.cfg.path(mc.script);
    if (!fs.existsSync(script)) throw new ModelError(`Не найден скрипт модели: ${script}`);
    const outCsv = path.join(workDir, 'result.csv'), dbgDir = path.join(workDir, 'debug');
    this.py = this.py || findPython(this.cfg);
    const args = ['-X', 'utf8', script, shotsDir, '--out', outCsv];
    if (mc.templates_dir) args.push('--templates', this.cfg.path(mc.templates_dir));
    if (this.cfg.tesseract_cmd) args.push('--tesseract-cmd', this.cfg.tesseract_cmd);
    if (debug) args.push('--debug', '--debug-dir', dbgDir);
    const harvesting = !!mc.harvest_flag && this.harvestEnabled(model);
    if (harvesting) args.push(mc.harvest_flag);
    await this.sem.acquire();
    let res;
    try {
      res = await new Promise((resolve, reject) => {
        const p = spawn(this.py, args, { cwd: workDir, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
        let err = ''; const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new ModelError(`Модель не уложилась в ${this.cfg.model_timeout_sec} с`)); }, this.cfg.model_timeout_sec * 1000);
        p.stdout.on('data', () => {}); p.stderr.on('data', d => { err = (err + d).slice(-600); });
        p.on('error', e => { clearTimeout(timer); reject(new ModelError(`Не удалось запустить Python для модели: ${e.message}`)); });
        p.on('close', code => { clearTimeout(timer); resolve({ code, err }); });
      });
    } finally { this.sem.release(); }
    if (res.code !== 0 || !fs.existsSync(outCsv)) throw new ModelError(`Модель завершилась с ошибкой (код ${res.code}).\n${res.err}`);
    if (harvesting) this.keepHarvest(model, workDir);
    const files = debug && fs.existsSync(dbgDir) ? fs.readdirSync(dbgDir).sort().map(f => path.join(dbgDir, f)) : [];
    return [outCsv, files];
  }

  keepHarvest(model, work) {
    const src = path.join(work, 'templates', '_harvest');
    if (!fs.existsSync(src)) return;
    const dst = path.join(this.cfg.dataDir, 'harvest', model); fs.mkdirSync(dst, { recursive: true });
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    for (const f of fs.readdirSync(src)) fs.renameSync(path.join(src, f), path.join(dst, `${stamp}_${f}`));
  }
}

module.exports = { ModelRunner, ModelError };
