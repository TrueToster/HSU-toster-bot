'use strict';
// «Провайдеры данных»: каждая функция умеет выгрузить и загрузить свои данные группы в виде набора файлов.
// На них строятся /data export|import и git-синхронизация. Новой функции достаточно зарегистрировать провайдер:
//   bot.registerProvider({ name, title, prefix, export(g) -> [{path,data}], import(g, files, opts) -> строка-итог })
// prefix — начало путей файлов этой функции внутри архива («templates/», «birthdays.json» ...).
const fs = require('fs');
const path = require('path');
const { DocSpace, DocError } = require('./docs/engine');
const { newRid } = require('./util');

const j = o => Buffer.from(JSON.stringify(o, null, 1), 'utf8');

function builtins(bot) {
  const space = g => bot.docSpace(g);
  return [
    {
      name: 'templates', title: 'Шаблоны документов', prefix: 'templates/',
      export(g, { only } = {}) {
        const s = space(g);
        return s.templates().filter(t => !only || only.toLowerCase() === t.name.toLowerCase()).map(t => ({ path: `templates/${t.name}.json`, data: j(t) }));
      },
      import(g, files, { replace = true, rename } = {}) {
        const s = space(g); s.ensure(); let n = 0; const errs = [];
        for (const f of files) {
          try { s.importTemplate(JSON.parse(f.data.toString('utf8')), { name: rename, replace }); n++; }
          catch (e) { if (e instanceof DocError || e instanceof SyntaxError) errs.push(`${path.basename(f.path)}: ${e.message}`); else throw e; }
        }
        return { n, errs, text: `шаблонов: ${n}` };
      },
    },
    {
      name: 'docs', title: 'Документы', prefix: 'docs/',
      export(g, { only } = {}) {            // only = «шаблон» или «шаблон/документ»
        const s = space(g); const out = [];
        const [ot, od] = only ? (only.includes('/') ? [only.slice(0, only.indexOf('/')), only.slice(only.indexOf('/') + 1)] : [only, null]) : [null, null];
        for (const folder of s.docFolders()) {
          if (ot && folder.toLowerCase() !== ot.toLowerCase()) continue;
          for (const f of s._docFiles(folder)) {
            if (od && path.basename(f, '.json').toLowerCase() !== od.toLowerCase()) continue;
            out.push({ path: `docs/${folder}/${path.basename(f)}`, data: fs.readFileSync(f) });
          }
        }
        return out;
      },
      import(g, files, { rename, templateName } = {}) {
        const s = space(g); s.ensure(); let n = 0; const errs = [];
        for (const f of files) {
          try {
            const parts = f.path.split('/');                       // docs/<шаблон>/<документ>.json
            const tname = templateName || parts[1];
            const obj = JSON.parse(f.data.toString('utf8'));
            if (!obj || typeof obj !== 'object' || typeof obj.values !== 'object' || Array.isArray(obj.values)) throw new DocError('это не документ (нет values)');
            const dname = rename || obj.name || path.basename(f.path, '.json');
            const tpl = s.findTemplate(tname);
            const folder = tpl ? tpl.name : require('./docs/engine').checkName(tname, 'Имя папки шаблона', s.lim.nameLen);
            const dn = require('./docs/engine').checkName(dname, 'Имя документа', s.lim.nameLen);
            const dir = path.join(s.ddir, folder); fs.mkdirSync(dir, { recursive: true });
            const exists = fs.readdirSync(dir).filter(x => x.endsWith('.json'));
            const file = path.join(dir, dn + '.json');
            if (!fs.existsSync(file) && exists.length >= s.lim.docs) throw new DocError('слишком много документов в шаблоне');
            const values = {}; for (const [k, v] of Object.entries(obj.values)) if (/^\d+$/.test(k) && (v == null || typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string')))) values[k] = v;
            const now = new Date().toISOString();
            fs.writeFileSync(file, JSON.stringify({ schema: 1, template: folder, name: dn, values, created: obj.created || now, updated: now }, null, 1), 'utf8');
            n++;
          } catch (e) { if (e instanceof DocError || e instanceof SyntaxError) errs.push(`${f.path}: ${e.message}`); else throw e; }
        }
        return { n, errs, text: `документов: ${n}` };
      },
    },
    {
      name: 'birthdays', title: 'Дни рождения', prefix: 'birthdays.json',
      export(g) { return [{ path: 'birthdays.json', data: j({ schema: 1, birthdays: g.birthdays, greeting: g.greeting || null }) }]; },
      import(g, files) {
        const f = files.find(x => x.path === 'birthdays.json'); if (!f) return { n: 0, errs: [], text: 'нет файла' };
        let obj; try { obj = JSON.parse(f.data.toString('utf8')); } catch { return { n: 0, errs: ['birthdays.json: не JSON'], text: '' }; }
        const list = Array.isArray(obj.birthdays) ? obj.birthdays : null;
        if (!list) return { n: 0, errs: ['birthdays.json: нет списка birthdays'], text: '' };
        const ok = list.filter(r => r && Number.isInteger(r.day) && Number.isInteger(r.month) && r.day >= 1 && r.day <= 31 && r.month >= 1 && r.month <= 12)
          .map(r => ({ ...r, rid: r.rid || newRid() }));
        g.birthdays = ok; bot.store.saveGroup(g.id);
        return { n: ok.length, errs: ok.length < list.length ? [`пропущено некорректных записей: ${list.length - ok.length}`] : [], text: `дней рождения: ${ok.length}` };
      },
    },
    {
      name: 'holidays', title: 'Праздники', prefix: 'holidays.json',
      export(g) {
        const d = (g.data && g.data.holidays) || {};
        const { sent, ...rest } = d;     // «уже поздравлено» не выгружаем
        return [{ path: 'holidays.json', data: j({ schema: 1, ...rest }) }];
      },
      import(g, files) {
        const f = files.find(x => x.path === 'holidays.json'); if (!f) return { n: 0, errs: [], text: 'нет файла' };
        let obj; try { obj = JSON.parse(f.data.toString('utf8')); } catch { return { n: 0, errs: ['holidays.json: не JSON'], text: '' }; }
        const d = (g.data = g.data || {}).holidays = { sent: {}, ...((g.data || {}).holidays || {}) };
        for (const k of ['off', 'custom', 'greetings', 'time', 'ping', 'next']) if (obj[k] !== undefined) d[k] = obj[k];
        bot.store.saveGroup(g.id);
        return { n: 1, errs: [], text: 'настройки праздников' };
      },
    },
  ];
}

// Категории по умолчанию для синхронизации и список для выбора
const CATEGORIES = ['templates', 'docs', 'birthdays', 'holidays'];

module.exports = { builtins, CATEGORIES };

// Реестр провайдеров на боте + сборка/применение набора файлов (для архива и git)
function installBundle(bot) {
  bot.providers = new Map();
  bot.registerProvider = p => bot.providers.set(p.name, p);
  for (const p of builtins(bot)) bot.registerProvider(p);
  const inProv = (p, f) => (p.prefix.endsWith('/') ? f.path.startsWith(p.prefix) : f.path === p.prefix);
  bot.providerNames = () => [...bot.providers.keys()];
  bot.collectBundle = (g, cats, opts) => cats.flatMap(c => bot.providers.get(c).export(g, opts));
  bot.applyBundle = (g, files, cats, opts = {}) => {
    const names = cats && cats.length ? cats : bot.providerNames(); const lines = []; const errs = []; const used = new Set();
    for (const name of names) {
      const p = bot.providers.get(name); if (!p) continue;
      const sub = files.filter(f => inProv(p, f)); sub.forEach(f => used.add(f));
      if (!sub.length) continue;
      const r = p.import(g, sub, opts); lines.push(r.text); errs.push(...r.errs);
    }
    const skipped = files.filter(f => !used.has(f)).length;
    if (skipped) errs.push(`пропущено незнакомых файлов: ${skipped}`);
    return { lines, errs };
  };
}

module.exports.installBundle = installBundle;
