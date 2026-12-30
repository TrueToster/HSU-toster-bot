'use strict';
// Функция «Пинг»: /ping all.
const { Feature } = require('./index');
const { TgApiError, TgNetworkError } = require('../tg');
const { esc } = require('../tables');
const { fmt, HELP_PING } = require('../texts');
const { sleep, userName } = require('../util');

class Ping extends Feature {
  constructor(bot) {
    super(bot);
    this.name = 'ping'; this.title = 'Пинг участников (/ping all)'; this.default = true;
    this.perms = { ping: false }; this.commands = ['ping'];
    return this;
  }
  help() { return fmt(HELP_PING, { bot: this.username, per: this.cfg.ping_per_message }); }
  async handle(cmd, ctx) { return this.cmdPing(ctx); }

  async cmdPing(ctx) {
    const g = ctx.g;
    if (!await this.allowed(g, 'ping', ctx.user)) return this.deny(ctx);
    const m = /^(\S+)\s*([\s\S]*)$/.exec(ctx.args);
    if (!m || m[1].toLowerCase() !== 'all') return this.reply(ctx, `Использование: <code>/ping@${this.username} all [текст]</code>`);
    const extra = m[2];
    const people = new Map();
    for (const [sid, mem] of Object.entries(g.members)) people.set(+sid, mem.n);
    try { for (const a of await this.api.call('getChatAdministrators', { chat_id: ctx.chat })) if (!a.user.is_bot && !people.has(a.user.id)) people.set(a.user.id, userName(a.user)); }
    catch (e) { if (!(e instanceof TgApiError || e instanceof TgNetworkError)) throw e; }
    if (!people.size) return this.reply(ctx, 'Пока я никого не знаю в этой группе.');
    const ids = [...people.keys()]; const per = Math.max(1, +this.cfg.ping_per_message);
    for (let i = 0; i < ids.length; i += per) {
      let body = ids.slice(i, i + per).map(x => `<a href="tg://user?id=${x}">${esc(people.get(x))}</a>`).join(' ');
      if (i === 0 && extra) body = esc(extra) + '\n' + body;
      await this.send(ctx.chat, body, undefined, { thread: ctx.thread, silentFail: true });
      if (i + per < ids.length) await sleep(this.cfg.ping_delay_sec * 1000);
    }
    try {
      const total = await this.api.call('getChatMemberCount', { chat_id: ctx.chat });
      if (total > people.size + 1) await this.reply(ctx, `ℹ️ Упомянуто ${people.size} из ${total - 1}: остальные ещё не писали в чат при мне.`);
    } catch (e) { if (!(e instanceof TgApiError || e instanceof TgNetworkError)) throw e; }
  }
}

module.exports = Ping;
