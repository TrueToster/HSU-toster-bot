'use strict';
// Каркас команд с подкомандами: таблица подкоманд -> гайд на всю команду (без аргументов), гайд на одну подкоманду
// (когда аргументов не хватает) и единая обработка ошибок. Используется командным вариантом интерфейса.
const { splitArgs, UserError } = require('./util');
const { DocError, esc } = require('./docs/engine');

class Command {
  // sub: { name, aliases?, usage, desc, example?, perm?, min?, run(ctx, args, raw) }
  constructor(feature, { name, title, subs }) { this.f = feature; this.name = name; this.title = title; this.subs = subs; }
  prefix() { return `/${this.name}@${this.f.username}`; }
  line(s) { return `<code>${this.prefix()} ${esc(s.usage)}</code> — ${esc(s.desc)}`; }
  guide() { return `<b>${esc(this.title)}</b>\n` + this.subs.map(s => this.line(s)).join('\n'); }
  subGuide(s) { return `ℹ️ <b>${this.prefix()} ${esc(s.name)}</b>\n${esc(s.desc)}\n<code>${this.prefix()} ${esc(s.usage)}</code>` + (s.example ? `\nПример: <code>${this.prefix()} ${esc(s.example)}</code>` : ''); }
  find(word) { const w = word.toLowerCase(); return this.subs.find(s => s.name === w || (s.aliases || []).includes(w)); }

  async dispatch(ctx) {
    const toks = splitArgs(ctx.args);
    if (!toks.length) return this.f.reply(ctx, this.guide());
    const s = this.find(toks[0]);
    if (!s) return this.f.reply(ctx, `Неизвестная подкоманда «${esc(toks[0])}».\n\n${this.guide()}`);
    if (s.perm && !await this.f.allowed(ctx.g, s.perm, ctx.user)) return this.f.deny(ctx);
    const args = toks.slice(1);
    if (args.length < (s.min || 0)) return this.f.reply(ctx, this.subGuide(s));
    try { await s.run(ctx, args, ctx.args.replace(/^\S+\s*/, '')); }
    catch (e) {
      if (e instanceof UserError || e instanceof DocError) return this.f.reply(ctx, `⚠️ ${esc(e.message)}\n\n${this.subGuide(s)}`);
      throw e;
    }
  }
}

module.exports = { Command };
