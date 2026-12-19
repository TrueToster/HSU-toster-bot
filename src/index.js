'use strict';
const { loadConfig } = require('./config');
const { Bot } = require('./bot');

const cfg = loadConfig(process.argv[2]);
const bot = new Bot(cfg);
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
bot.run().catch(e => { console.error(e); process.exit(1); });
