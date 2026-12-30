'use strict';
// Клиент Telegram Bot API без зависимостей. SOCKS5 (RFC 1928/1929) написан вручную,
// имя хоста отдаётся прокси (socks5h), так что локальный DNS не нужен.
const net = require('net');
const tls = require('tls');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

class TgNetworkError extends Error {}
class TgApiError extends Error {
  constructor(code, description, parameters) {
    super(`${code}: ${description}`);
    this.code = code; this.description = description; this.parameters = parameters || {};
  }
}

function parseProxy(url) {
  if (!url) return null;
  const u = new URL(url);
  if (!['socks5:', 'socks5h:'].includes(u.protocol)) throw new Error(`Поддерживается только socks5://, получено: ${url}`);
  return { host: u.hostname, port: Number(u.port) || 1080,
           user: u.username ? decodeURIComponent(u.username) : null,
           password: u.password ? decodeURIComponent(u.password) : '' };
}

const REPLIES = { 1: 'general failure', 2: 'not allowed by ruleset', 3: 'network unreachable', 4: 'host unreachable',
  5: 'connection refused', 6: 'TTL expired', 7: 'command not supported', 8: 'address type not supported' };

// читатель нужного числа байт из сокета
function reader(sock) {
  let buf = Buffer.alloc(0), waiter = null, err = null;
  const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
  sock.on('data', d => { buf = Buffer.concat([buf, d]); wake(); });
  sock.on('error', e => { err = e; wake(); });
  sock.on('close', () => { err = err || new Error('соединение закрыто прокси'); wake(); });
  return async function read(n) {
    while (buf.length < n) {
      if (err) throw new TgNetworkError('SOCKS5: ' + err.message);
      await new Promise(r => { waiter = r; });
    }
    const out = buf.subarray(0, n); buf = buf.subarray(n); return out;
  };
}

async function socks5Connect(proxy, host, port, timeoutMs = 30000) {
  const sock = net.connect({ host: proxy.host, port: proxy.port });
  sock.setTimeout(timeoutMs, () => sock.destroy(new Error('timeout')));
  await new Promise((res, rej) => { sock.once('connect', res); sock.once('error', e => rej(new TgNetworkError(
    `Не удалось подключиться к прокси ${proxy.host}:${proxy.port}: ${e.message}`))); });
  const read = reader(sock);
  try {
    const methods = proxy.user ? [0, 2] : [0];
    sock.write(Buffer.from([5, methods.length, ...methods]));
    const [ver, method] = await read(2);
    if (ver !== 5 || method === 0xff) throw new TgNetworkError('SOCKS5: прокси не принял методы аутентификации');
    if (method === 2) {
      const u = Buffer.from(proxy.user), p = Buffer.from(proxy.password || '');
      sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
      const [, st] = await read(2);
      if (st !== 0) throw new TgNetworkError('SOCKS5: неверный логин/пароль прокси');
    }
    const hb = Buffer.from(host, 'ascii'); const pb = Buffer.alloc(2); pb.writeUInt16BE(port);
    sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hb.length]), hb, pb]));
    const [, rep, , atyp] = await read(4);
    if (rep !== 0) throw new TgNetworkError('SOCKS5: ошибка прокси: ' + (REPLIES[rep] || rep));
    if (atyp === 1) await read(6); else if (atyp === 4) await read(18); else if (atyp === 3) { const [l] = await read(1); await read(l + 2); }
    sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close');
    sock.setTimeout(0);
    return sock;
  } catch (e) { sock.destroy(); throw e; }
}

function encodeMultipart(fields, files) {
  const boundary = '----toster' + crypto.randomBytes(12).toString('hex');
  const parts = [];
  for (const [k, v] of Object.entries(fields))
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
  for (const [k, [fname, data, mime]] of Object.entries(files))
    parts.push(Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"; filename="${fname.replace(/"/g, '_')}"\r\nContent-Type: ${mime}\r\n\r\n`, 'utf8'), data, Buffer.from('\r\n')]));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: 'multipart/form-data; boundary=' + boundary };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

class TelegramAPI {
  constructor(token, proxyUrl, apiBase = 'https://api.telegram.org') {
    this.token = token; this.proxy = parseProxy(proxyUrl);
    const u = new URL(apiBase);
    this.secure = u.protocol === 'https:'; this.host = u.hostname; this.port = Number(u.port) || (this.secure ? 443 : 80);
  }

  _request(method, path, body, headers, timeoutMs) {
    return new Promise((resolve, reject) => {
      const lib = this.secure ? https : http;
      const self = this;
      const agent = new lib.Agent({ keepAlive: false });
      agent.createConnection = function (options, cb) {
        const open = self.proxy ? socks5Connect(self.proxy, self.host, self.port, timeoutMs)
                                : Promise.resolve(net.connect({ host: self.host, port: self.port }));
        open.then(sock => {
          if (!self.secure) return cb(null, sock);
          const t = tls.connect({ socket: sock, servername: self.host });
          t.once('secureConnect', () => cb(null, t)); t.once('error', cb);
        }).catch(cb);
      };
      const req = lib.request({ host: this.host, port: this.port, path, method, headers: { ...headers, 'Content-Length': body ? body.length : 0 }, agent }, res => {
        const chunks = []; res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, raw: Buffer.concat(chunks) }));
        res.on('error', e => reject(new TgNetworkError(e.message)));
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
      req.on('error', e => reject(e instanceof TgNetworkError ? e : new TgNetworkError(`${e.name}: ${e.message}`)));
      if (body) req.write(body);
      req.end();
    });
  }

  async call(method, params = {}, { files = null, timeout = 30, retries = 2 } = {}) {
    const clean = {}; for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) clean[k] = v;
    let body, headers;
    if (files) {
      const fields = {}; for (const [k, v] of Object.entries(clean)) fields[k] = typeof v === 'string' ? v : JSON.stringify(v);
      const mp = encodeMultipart(fields, files); body = mp.body; headers = { 'Content-Type': mp.contentType };
    } else { body = Buffer.from(JSON.stringify(clean), 'utf8'); headers = { 'Content-Type': 'application/json' }; }
    const path = `/bot${this.token}/${method}`;
    let attempt = 0;
    for (;;) {
      let r;
      try { r = await this._request('POST', path, body, headers, timeout * 1000); }
      catch (e) { if (++attempt > retries) throw e; await sleep(Math.min(2000 * attempt, 5000)); continue; }
      let data;
      try { data = JSON.parse(r.raw.toString('utf8')); } catch { throw new TgNetworkError(`Некорректный ответ Telegram (HTTP ${r.status})`); }
      if (data.ok) return data.result;
      const err = new TgApiError(data.error_code || r.status, data.description || '', data.parameters);
      if (err.code === 429 && err.parameters.retry_after && attempt < retries) { attempt++; await sleep(Math.min(err.parameters.retry_after + 1, 60) * 1000); continue; }
      throw err;
    }
  }

  async download(filePath, timeout = 60) {
    const r = await this._request('GET', `/file/bot${this.token}/${filePath}`, null, {}, timeout * 1000);
    if (r.status !== 200) throw new TgNetworkError(`Не удалось скачать файл (HTTP ${r.status})`);
    return r.raw;
  }
}

module.exports = { TelegramAPI, TgApiError, TgNetworkError, parseProxy, socks5Connect, encodeMultipart };
