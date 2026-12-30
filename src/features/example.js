'use strict';
// Шаблон новой функции. Скопируйте файл, переименуйте класс/name и добавьте класс в loadFeatures() (features/index.js).
// Команда: /hello@бот [текст].
const { Feature } = require('./index');
const { esc } = require('../tables');

class Example extends Feature {
  constructor(bot) {
    super(bot);
    this.name = 'example';                 // ключ для /settings и feature_defaults
    this.title = 'Пример (/hello)';
    this.default = false;                  // в новых группах выключена, пока владелец не включит
    this.perms = { example_use: true };    // право -> доступно ли всем по умолчанию (настраивается /perms)
    this.commands = ['hello'];
    this.debugHelp = ['<code>example</code> — тестовая отладочная подкоманда'];
    return this;
  }
  help() { return `<b>👋 Пример</b>\n<code>/hello@${this.username} [текст]</code> — бот здоровается`; }

  async handle(cmd, ctx) {
    const g = ctx.g;
    if (!await this.allowed(g, 'example_use', ctx.user)) return this.deny(ctx);
    // данные, общие для всей группы (маленькие): внутри JSON группы
    const d = this.featureData(g, this.name);
    d.count = (d.count || 0) + 1;
    this.store.saveGroup(g.id);
    // большие файлы (документы, шаблоны): своя папка data/features/example/<id группы>/
    // const file = require('path').join(this.featureDir(g, this.name), 'doc.json');
    await this.reply(ctx, `Привет! ${esc(ctx.args)} (вызовов в этой группе: ${d.count})`);
  }
  async onMessage(g, m) {}   // реакция на любые сообщения группы (пока функция включена)
  async tick(g) {}           // периодические задачи (раз в scheduler_interval_sec)
  async debug(sub, rest, ctx) {
    if (sub === 'example') { await this.reply(ctx, 'example debug ok'); return true; }
    return false;
  }
}

module.exports = Example;
