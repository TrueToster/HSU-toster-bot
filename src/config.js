'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');   // корень проекта: только рабочие файлы из git
// Конфиг и данные лежат ЗА проектом: ~/project/name -> ~/project/name_DATA/{config.json,data/}. Переопределить: TOSTER_DATA.
const DATA_ROOT = process.env.TOSTER_DATA ? path.resolve(process.env.TOSTER_DATA) : path.join(path.dirname(ROOT), path.basename(ROOT) + '_DATA');
const DEFAULTS = {
  token: '', proxy: 'socks5://192.168.1.42:10808', api_base: 'https://api.telegram.org', bot_username: 'hsu_toster_bot',
  admin_password: 'Лера', developer_usernames: ['true_toster'],
  developer_links: { github: 'https://github.com/TrueToster', telegram: '@true_toster', discord: 'true_toster' },
  timezone: 'Europe/Moscow', utc_offset_minutes: 180, feature_defaults: { birthdays: true, ping: true, holidays: true, documents: false, data: true, menu: true },
  docs_limits: { templates: 5, fields: 30, docs: 500, valueLen: 500 },
  git_sync_interval_hours: 8, git_username: 'x-access-token', git_cmd: 'git', git_allow_file: false, birthday_hour: 9, birthday_minute: 0,
  birthday_mention_emoji: '🥳', default_greeting: '🎉 С днём рождения %user&! 🎂',
  artifact_parser_enabled: true, data_dir: 'data', max_tables_per_user: 2, max_screenshots_per_batch: 40,
  scheduler_interval_sec: 20, ping_per_message: 4, ping_delay_sec: 3.2,
  model_python: '', tesseract_cmd: '', model_timeout_sec: 240, model_concurrency: 2,
  models: {}, type_aliases: { Shiiit: 'Щит' }, artifact_types: [],
  tones: [{ name: 'Темное', emoji: '⚫', aliases: ['⬛', '🖤'] }, { name: 'Светлое', emoji: '⚪', aliases: ['⬜', '🤍'] }],
  icon_map: {},
};

function loadConfig(file) {
  file = file || process.env.TOSTER_CONFIG || path.join(DATA_ROOT, 'config.json');
  if (!fs.existsSync(file)) {
    const example = path.join(ROOT, 'config.example.json');
    if (path.resolve(file) === path.join(DATA_ROOT, 'config.json') && fs.existsSync(example)) {
      fs.mkdirSync(DATA_ROOT, { recursive: true }); fs.copyFileSync(example, file);
      console.error(`Создан шаблон конфига ${file} — впишите token (и при желании другие настройки) и запустите снова.`); process.exit(1);
    }
    console.error(`Не найден конфиг ${file} — скопируйте config.example.json туда и впишите токен.`); process.exit(1);
  }
  const cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  if (process.env.BOT_TOKEN) cfg.token = process.env.BOT_TOKEN;
  if (!cfg.token || cfg.token.includes('ВСТАВЬТЕ')) { console.error('В config.json не задан token (или переменная BOT_TOKEN).'); process.exit(1); }
  cfg.root = ROOT;
  cfg.path = p => (path.isAbsolute(p) ? p : path.join(ROOT, p));
  cfg.dataRoot = DATA_ROOT;
  cfg.dataDir = path.isAbsolute(cfg.data_dir) ? cfg.data_dir : path.join(DATA_ROOT, cfg.data_dir);
  for (const old of ['data', 'config.json']) if (fs.existsSync(path.join(ROOT, old)) && !fs.existsSync(path.join(DATA_ROOT, old))) console.error(`ВНИМАНИЕ: найден старый ${path.join(ROOT, old)} — перенесите его в ${DATA_ROOT}`);
  return cfg;
}

module.exports = { loadConfig, ROOT, DATA_ROOT };
