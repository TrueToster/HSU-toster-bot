'use strict';
// Главное меню группы (кнопочный вариант): /menu — единая точка входа. Остальные команды помнить не нужно.
const { Feature } = require('./index');
const { kb } = require('../docs/explorer');
const { esc } = require('../docs/engine');

class Menu extends Feature {
  constructor(bot) {
    super(bot);
    this.name = 'menu'; this.title = 'Главное меню (/menu)'; this.default = true; this.commands = ['menu'];
    return this;
  }
  help() { return '<b>📋 Меню</b>\n<code>/menu</code> — все возможности бота кнопками: документы, шаблоны, данные, функции, справка.'; }
  async handle(cmd, ctx) { return this.home(ctx, null); }
  async home(ctx, mid) {
    const rows = [[['📄 Документы', 'f:documents:m'], ['🧩 Шаблоны', 'f:documents:tm']], [['💾 Данные и git', 'f:data:m'], ['⚙️ Функции', 'f:menu:s']], [['❓ Справка', 'f:menu:help']]];
    const text = '📋 <b>Меню</b>\nВыберите раздел. Дни рождения, праздники и пинг работают командами — см. «Справка».';
    return mid ? this.bot.edit(ctx.chat, mid, text, kb(rows)) : this.bot.send(ctx.chat, text, kb(rows), { thread: ctx.thread, replyTo: ctx.m && ctx.m.message_id, silentFail: true });
  }
  async onCallback(cq, g, rest, ctx0) {
    const ctx = { ...ctx0, g, m: cq.message }; const mid = cq.message.message_id; const [code, a1] = rest.split(':');
    if (code === 'h') return this.home(ctx, mid);
    if (code === 'help') return this.bot.edit(ctx.chat, mid, this.bot.groupHelp(g), kb([[['⬅️ Меню', 'f:menu:h']]]));
    if (code === 's' || code === 't') {
      if (code === 't') {
        if (!await this.allowed(g, 'edit_settings', ctx.user)) return 'Менять функции может владелец группы.';
        const f = this.bot.featureByName.get(a1); if (!f || f.name === 'menu') return 'Неизвестная функция.';
        const on = !this.bot.featureEnabled(g, f.name);
        g.settings = g.settings || {}; g.settings.features = g.settings.features || {}; g.settings.features[f.name] = on; this.bot.store.saveGroup(g.id);
        try { on ? f.onEnable(g) : f.onDisable(g); } catch (e) { this.bot.log.error(`feature ${f.name}: ${e && e.stack}`); }
      }
      const rows = this.bot.features.filter(f => f.name !== 'menu').map(f => [[`${this.bot.featureEnabled(g, f.name) ? '🟢' : '⚪'} ${f.name} — ${f.title.replace(/\s*\(.*\)/, '').slice(0, 30)}`, `f:menu:t:${f.name}`]]);
      rows.push([['⬅️ Меню', 'f:menu:h']]);
      return this.bot.edit(ctx.chat, mid, '⚙️ <b>Функции группы</b>\nНажмите, чтобы включить или выключить (владелец группы).', kb(rows));
    }
  }
}
module.exports = Menu;
