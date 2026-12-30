'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const T = require(path.join(ROOT, 'src/tables.js'));
const bd = require(path.join(ROOT, 'src/birthdays.js'));
const { parseProxy, socks5Connect } = require(path.join(ROOT, 'src/tg.js'));
const cfg = require(path.join(ROOT, 'config.example.json'));
const cat = new T.Catalog(cfg);

test('разбор +строк', () => {
  const cases = [['+7 🟣 120 2 ⚪ 1', [7, 'Добыча', 120, 2, 'Светлое', 1]], ['+5🔵150', [5, 'Щит', 150, 1, null, 0]],
    ['+10 🔴 99% x3 ⚫ 2', [10, 'Оружие', 99, 3, 'Темное', 2]], ['+4 🟡 100 1 ⚪\ufe0f 1', [4, 'Транспорт', 100, 1, 'Светлое', 1]]];
  for (const [line, exp] of cases) {
    const op = T.parseEditText(line, cat)[0]; assert.equal(op[0], 'add', JSON.stringify(op));
    const i = op[1]; assert.deepEqual([i.level, i.type, i.percent, i.count, i.tone, i.module], exp);
  }
});
test('ошибки разбора', () => {
  for (const l of ['+7 🟣', '+7 ⬜ 120', '+7 🔵 120 1 ⚪ 2', '+0 🟣 100', '+7 🟣 100 1 2', 'x']) assert.equal(T.parseEditText(l, cat)[0][0], 'err', l);
});
test('номера в "-" считаются по снимку', () => {
  const items = []; T.applyOps(items, T.parseEditText('+1 🟣 100 3\n+2 🔵 100 1', cat), cat);
  T.applyOps(items, T.parseEditText('-1\n-1\n-2 1\n+1 🟣 100 1', cat), cat);
  assert.deepEqual(items.map(i => [i.type, i.count]), [['Добыча', 2]]);
});
test('рендер: все форматы, экранирование, нарезка длинных', () => {
  const items = [{ type: 'Добыча', level: 7, percent: 120, count: 2, tone: 'Светлое', module: 1 }];
  for (const f of ['table', 'list', 'csv']) { const o = T.renderTable('T<>', f, items, cat); assert.ok(o[0].includes('&lt;&gt;')); assert.ok(o.join('').includes('Кризис')); }
  const big = Array.from({ length: 400 }, (_, i) => ({ type: 'Щит', level: 1 + i % 9, percent: 100 + i, count: 1, tone: null, module: 0 }));
  const parts = T.renderTable('big', 'table', big, cat); assert.ok(parts.length > 1 && parts.every(p => p.length < 4096));
});
test('даты и високосный', () => {
  assert.deepEqual(bd.parseDate('29.02'), [29, 2, null]);
  for (const b of ['30.02', '1.13', 'x', '1.1.1800', '1.1.2999']) assert.throws(() => bd.parseDate(b, new Date(Date.UTC(2026, 0, 1))), b);
  const r = { day: 29, month: 2 };
  assert.equal(bd.dueOn([r], { year: 2027, month: 2, day: 28 }).length, 1);
  assert.equal(bd.dueOn([r], { year: 2028, month: 2, day: 28 }).length, 0);
  assert.equal(bd.dueOn([r], { year: 2028, month: 2, day: 29 }).length, 1);
});
test('поздравление: смайлик-упоминание первой строкой, %user& = @username', () => {
  const d = { year: 2026, month: 1, day: 1 };
  const r = { uid: 5, username: 'u', day: 1, month: 1, year: 2000, greeting: '<b>&amp; %age& %user&' };
  const out = bd.renderGreeting(r, d, cfg);
  assert.ok(out.startsWith('<a href="tg://user?id=5">🥳</a>\n')); assert.ok(out.includes('&lt;b&gt;&amp;amp; 26 @u'));
  assert.equal(bd.renderGreeting({ uid: null, username: 'zed', day: 1, month: 1, greeting: 'Привет %user&' }, d, cfg), '🥳\nПривет @zed');
  assert.ok(bd.renderGreeting({ uid: 7, name: 'Ann', day: 1, month: 1, greeting: '%user&' }, d, cfg).includes('<a href="tg://user?id=7">Ann</a>'));
});
test('SOCKS5: домен уходит прокси, а не резолвится локально', async () => {
  const seen = {};
  const srv = net.createServer(c => {
    let st = 0, buf = Buffer.alloc(0);
    c.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (st === 0 && buf.length >= 3) { c.write(Buffer.from([5, 0])); buf = buf.subarray(3); st = 1; }
      if (st === 1 && buf.length >= 5 && buf.length >= 5 + buf[4] + 2) {
        seen.host = buf.subarray(5, 5 + buf[4]).toString(); seen.port = buf.readUInt16BE(5 + buf[4]);
        c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); st = 2;
      }
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const s = await socks5Connect(parseProxy(`socks5://127.0.0.1:${srv.address().port}`), 'api.telegram.org', 443, 5000);
  s.destroy(); srv.close();
  assert.deepEqual(seen, { host: 'api.telegram.org', port: 443 });
});
test('разбор прокси', () => {
  const p = parseProxy('socks5://u:p%40@h:1080'); assert.deepEqual([p.host, p.port, p.user, p.password], ['h', 1080, 'u', 'p@']);
  assert.throws(() => parseProxy('http://h:1'));
});

test('данные лежат за проектом', () => {
  const path = require('path'); const { ROOT, DATA_ROOT } = require('../src/config');
  assert.equal(path.basename(DATA_ROOT), path.basename(ROOT) + '_DATA');
  assert.equal(path.dirname(DATA_ROOT), path.dirname(ROOT));
});

test('splitArgs: кавычки', () => {
  const { splitArgs } = require('../src/util');
  assert.deepEqual(splitArgs('add 01.05 "Первомай" «Ура, праздник!»'), ['add', '01.05', 'Первомай', 'Ура, праздник!']);
});

// ---- новые модули: splitArgs, archive, DocSpace, gitsync.checkUrl
const { splitArgs: sa2 } = require('../src/util');
const archive = require('../src/archive');
const { DocSpace, DocError } = require('../src/docs/engine');
const { checkUrl, checkBranch } = require('../src/gitsync');
const fsx = require('fs'), osx = require('os'), pathx = require('path');

test('splitArgs: кавычки, пары N:"v", запятая после кавычки', () => {
  assert.deepEqual(sa2('create "Досье игрока" Иван'), ['create', 'Досье игрока', 'Иван']);
  assert.deepEqual(sa2('1:"Иван Иванов", 2:"x"'), ['1:Иван Иванов', '2:x']);
  assert.deepEqual(sa2('2="Иван Иванов"'), ['2=Иван Иванов']);
  assert.deepEqual(sa2('«а б» “в г”'), ['а б', 'в г']);
});
test('archive: tar.gz туда-обратно с кириллицей и защита от ../', () => {
  const files = [{ path: 'docs/Досье игрока/Очень длинное имя документа номер один.json', data: Buffer.from('{"a":1}') }, { path: 'birthdays.json', data: Buffer.from('[]') }];
  const back = archive.unpack(archive.pack(files));
  assert.equal(back.length, 2); assert.equal(back[0].path, files[0].path); assert.equal(back[0].data.toString(), '{"a":1}');
  assert.throws(() => archive.unpack(archive.pack([{ path: '../evil.json', data: Buffer.from('x') }])));
});
test('DocSpace: шаблоны, типы, документы, запросы, лимит', () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'ds-')); const s = new DocSpace(dir, { templates: 2 }); s.ensure();
  s.createTemplate('Досье'); s.addField('Досье', 'Имя', { kind: 'text' }); s.addField('Досье', 'Группа', { kind: 'one', values: ['1', '2'] });
  s.createDoc('Досье', 'Иван'); s.setValues('Иван', [{ id: 1, raw: 'Иван Иванов' }, { id: 2, raw: '2' }]);
  assert.throws(() => s.setValues('Иван', [{ id: 2, raw: '9' }]), DocError);
  s.setValues('Иван', [{ id: 1, raw: '-' }, { id: 2, raw: 'null' }]);
  const d = s.loadDoc(s.findDoc('Иван')).doc.values; assert.equal(d['1'], 'Иван Иванов'); assert.equal(d['2'], null);
  s.createDoc('Досье', 'Анна'); s.setValues('Анна', [{ id: 2, raw: '1' }]);
  assert.deepEqual(s.query('Досье', { where: [{ id: 2, op: '=', value: '1' }] }).rows.map(r => r.name), ['Анна']);
  assert.deepEqual(s.query('Досье', { where: [{ id: '*', op: '~', value: 'иванов' }] }).rows.map(r => r.name), ['Иван']);
  s.delField('Досье', 1); assert.equal('1' in s.loadDoc(s.findDoc('Иван')).doc.values, false);
  assert.equal(s.addField('Досье', 'Новый', { kind: 'text' }).field.id, 3);   // номера не переиспользуются
  s.createTemplate('Т2'); assert.throws(() => s.createTemplate('Т3'), DocError);
  assert.throws(() => s.createTemplate('a/b'), DocError);
  fsx.rmSync(dir, { recursive: true, force: true });
});
test('gitsync: проверка ссылки и ветки', () => {
  assert.ok(checkUrl('https://github.com/u/r.git', false));
  assert.throws(() => checkUrl('https://x.y/z.git;rm', false)); assert.throws(() => checkUrl('file:///tmp/x', false)); assert.throws(() => checkUrl('ext::sh -c x', false));
  assert.ok(checkUrl('file:///tmp/x.git', true)); assert.throws(() => checkBranch('-bad')); assert.equal(checkBranch('main'), 'main');
});

test('bot.splitText: длинный текст режется по строкам до 4096', () => {
  const { Bot } = require('../src/bot');
  const long = Array.from({ length: 400 }, (_, i) => `<b>строка ${i}</b> ` + 'x'.repeat(30)).join('\n');
  const parts = Bot.prototype.splitText(long);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 3900));
  assert.equal(parts.join('\n'), long);
});
