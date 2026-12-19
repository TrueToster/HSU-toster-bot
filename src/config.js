'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULTS = {
  token: '', proxy: 'socks5://192.168.1.42:10808', api_base: 'https://api.telegram.org', bot_username: 'hsu_toster_bot',
  admin_password: 'Лера', developer_usernames: ['true_toster'],
  developer_links: { github: 'https://github.com/TrueToster', telegram: '@true_toster', discord: 'true_toster' },
  timezone: 'Europe/Moscow', utc_offset_minutes: 180, birthday_hour: 9, birthday_minute: 0,
  birthday_mention_emoji: '🥳', default_greeting: '🎉 С днём рождения %user&! 🎂',
  artifact_parser_enabled: true, data_dir: 'data', max_tables_per_user: 2, max_screenshots_per_batch: 40,
  scheduler_interval_sec: 20, ping_per_message: 4, ping_delay_sec: 3.2,
  model_python: '', tesseract_cmd: '', model_timeout_sec: 240, model_concurrency: 2,
  models: {}, type_aliases: { Shiiit: 'Щит' }, artifact_types: [],
  tones: [{ name: 'Темное', emoji: '⚫', aliases: ['⬛', '🖤'] }, { name: 'Светлое', emoji: '⚪', aliases: ['⬜', '🤍'] }],
  icon_map: {},
};

function loadConfig(file) {
  file = file || process.env.TOSTER_CONFIG || path.join(ROOT, 'config.json');
  if (!fs.existsSync(file)) { console.error(`Не найден конфиг ${file} — скопируйте config.example.json в config.json и впишите токен.`); process.exit(1); }
  const cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  if (process.env.BOT_TOKEN) cfg.token = process.env.BOT_TOKEN;
  if (!cfg.token || cfg.token.includes('ВСТАВЬТЕ')) { console.error('В config.json не задан token (или переменная BOT_TOKEN).'); process.exit(1); }
  cfg.root = ROOT;
  cfg.path = p => (path.isAbsolute(p) ? p : path.join(ROOT, p));
  cfg.dataDir = cfg.path(cfg.data_dir);
  return cfg;
}

module.exports = { loadConfig, ROOT };
