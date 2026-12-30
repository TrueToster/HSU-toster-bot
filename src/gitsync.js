'use strict';
// Синхронизация данных группы с git-репозиторием через установленный на сервере git (любой хостинг, один коммит на пачку файлов).
// Трафик идёт через тот же SOCKS5-прокси, что и Telegram. Токен передаётся через переменные окружения (не попадает в аргументы процесса и в .git/config).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

class GitError extends Error {}

const BRANCH_RE = /^[A-Za-z0-9._\/-]{1,100}$/;
function checkBranch(b) {
  if (!BRANCH_RE.test(b) || b.startsWith('-') || b.includes('..') || b.endsWith('/') || b.endsWith('.lock')) throw new GitError('Недопустимое имя ветки.');
  return b;
}
function checkUrl(u, allowFile) {
  const s = String(u || '').trim();
  const SAFE = /^[\w.~:\/?#@!$&()*+,=%\-]+$/;
  if (/^https?:\/\//i.test(s) && SAFE.test(s)) return s;
  if (allowFile && /^file:\/\//i.test(s) && SAFE.test(s)) return s;
  throw new GitError('Ссылка должна быть вида https://github.com/пользователь/репозиторий.git');
}

class GitSync {
  constructor(bot) { this.bot = bot; this.busy = new Set(); }
  get cfg() { return this.bot.cfg; }

  workDir(gid, repoId) { return path.join(this.cfg.dataRoot, 'gitwork', String(gid), repoId); }
  subdir(g, repo) { return (repo.subdir || `groups/${g.id}`).replace(/^\/+|\/+$/g, ''); }

  _env(url, token) {
    const cfgs = [['credential.helper', ''], ['core.askPass', ''], ['gc.auto', '0']];
    if (/^https?:/i.test(url)) {
      if (this.cfg.proxy) cfgs.push(['http.proxy', String(this.cfg.proxy).replace(/^socks5:/i, 'socks5h:')]);
      if (token) cfgs.push(['http.extraHeader', 'Authorization: Basic ' + Buffer.from(`${this.cfg.git_username || 'x-access-token'}:${token}`).toString('base64')]);
    }
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', GIT_ALLOW_PROTOCOL: this.cfg.git_allow_file ? 'https:http:file' : 'https:http', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: String(cfgs.length) };
    cfgs.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
    return env;
  }
  _run(args, { cwd, url, token, timeout = 180000 } = {}) {
    return new Promise((resolve, reject) => {
      execFile(this.cfg.git_cmd || 'git', args, { cwd, env: this._env(url || '', token), timeout, maxBuffer: 20 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        let msg = String(stderr || err.message || '').trim().split('\n').filter(Boolean).slice(-3).join(' | ');
        if (token) msg = msg.split(token).join('***');
        if (err.code === 'ENOENT') msg = 'на сервере не установлен git';
        else if (err.killed) msg = 'git не ответил вовремя';
        reject(new GitError(msg || 'git завершился с ошибкой'));
      });
    });
  }

  // Проверка доступа: читает список веток (с токеном для приватных). -> { hasBranch }
  async check(repo, token) {
    const url = checkUrl(repo.url, this.cfg.git_allow_file); const branch = checkBranch(repo.branch);
    const out = await this._run(['ls-remote', '--heads', url, `refs/heads/${branch}`], { url, token, timeout: 60000 });
    return { hasBranch: out.trim().length > 0 };
  }

  async _prepare(g, repo, token) {
    const url = checkUrl(repo.url, this.cfg.git_allow_file); const branch = checkBranch(repo.branch);
    const dir = this.workDir(g.id, repo.id); fs.mkdirSync(dir, { recursive: true });
    const run = (args, o = {}) => this._run(args, { cwd: dir, url, token, ...o });
    if (!fs.existsSync(path.join(dir, '.git'))) await run(['init', '-q']);
    try { await run(['remote', 'set-url', 'origin', url]); } catch { await run(['remote', 'add', 'origin', url]); }
    const has = (await run(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeout: 60000 })).trim().length > 0;
    if (has) {
      await run(['fetch', '-q', '--depth', '1', 'origin', `refs/heads/${branch}`]);
      await run(['checkout', '-q', '-f', '-B', branch, 'FETCH_HEAD']);
    } else {
      await run(['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
      try { await run(['rm', '-rq', '--cached', '.']); } catch { /* пустой индекс */ }
    }
    return { run, dir, branch, hasRemote: has };
  }

  // Копия данных группы -> репозиторий. -> { changed: bool, text }
  async sync(g, repo, cats) {
    const key = `${g.id}:${repo.id}`;
    if (this.busy.has(key)) throw new GitError('Синхронизация уже идёт.');
    this.busy.add(key);
    try {
      const token = repo.type === 'close' ? this.bot.secrets.get(g.id, repo.id) : null;
      if (repo.type === 'close' && !token) throw new GitError('Для приватного репозитория не задан токен.');
      if (repo.type !== 'close') throw new GitError('Репозиторий типа open доступен только для чтения. Для резервной копии подключите приватный (close) с токеном.');
      const providers = cats.filter(c => this.bot.providers.has(c));
      let lastErr;
      for (let attempt = 0; attempt < 2; attempt++) {
        const { run, dir, branch } = await this._prepare(g, repo, token);
        const sub = this.subdir(g, repo); const base = path.join(dir, sub);
        for (const c of providers) {
          const p = this.bot.providers.get(c);
          fs.rmSync(path.join(base, p.prefix), { recursive: true, force: true });
        }
        for (const f of this.bot.collectBundle(g, providers)) {
          const target = path.join(base, f.path); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, f.data);
        }
        await run(['add', '-A', '--', sub]);
        const st = (await run(['status', '--porcelain', '--', sub])).trim();
        if (!st) return { changed: false, text: 'изменений нет' };
        const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
        await run(['-c', 'user.name=hsu_toster_bot', '-c', 'user.email=bot@localhost', 'commit', '-q', '-m', `backup ${g.id} ${stamp}`]);
        try { await run(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]); return { changed: true, text: `выгружено файлов: ${st.split('\n').length}` }; }
        catch (e) { lastErr = e; if (!/rejected|fetch first|non-fast-forward|stale/i.test(e.message)) throw e; }
      }
      throw lastErr;
    } finally { this.busy.delete(key); }
  }

  // Репозиторий -> набор файлов группы (для /data git restore)
  async read(g, repo, cats) {
    const token = repo.type === 'close' ? this.bot.secrets.get(g.id, repo.id) : null;
    const { dir, hasRemote } = await this._prepare(g, repo, token);
    if (!hasRemote) throw new GitError('В репозитории нет такой ветки.');
    const base = path.join(dir, this.subdir(g, repo));
    if (!fs.existsSync(base)) throw new GitError(`В репозитории нет папки ${this.subdir(g, repo)}.`);
    const out = [];
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), p);
        else if (e.isFile() && fs.statSync(path.join(d, e.name)).size < 2 * 1024 * 1024) out.push({ path: p, data: fs.readFileSync(path.join(d, e.name)) });
      }
    };
    walk(base, '');
    return out;
  }
  forget(gid, repoId) { fs.rmSync(this.workDir(gid, repoId), { recursive: true, force: true }); }
}

module.exports = { GitSync, GitError, checkUrl, checkBranch };
