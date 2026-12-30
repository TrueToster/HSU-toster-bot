'use strict';
// Функции (features) группового бота. Каждая большая функция — отдельный класс-наследник Feature в отдельном файле
// этой папки. Чтобы подключить новую, добавьте её класс в список FEATURES внизу. Инструкция — FEATURES.md в корне проекта.

class Feature {
  // Переопределяйте поля в подклассе (как class fields):
  //   name     — ключ: /settings, config.json -> feature_defaults, данные группы
  //   title    — название для /settings
  //   default  — включена ли в новой группе (feature_defaults может переопределить)
  //   perms    — права функции: { имя_права: доступно_всем_по_умолчанию }
  //   commands — команды функции (без «/»)
  //   debugHelp— строки-подсказки для /debug (HTML)
  constructor(bot) {
    this.bot = bot;
    this.name = ''; this.title = ''; this.default = true; this.perms = {}; this.commands = []; this.debugHelp = [];
    // любые методы/поля бота доступны как this.<имя>: this.send, this.api, this.store, this.cfg, this.reply ...
    return new Proxy(this, {
      get(t, p, r) {
        if (p in t || typeof p === 'symbol') return Reflect.get(t, p, r);
        const v = t.bot[p];
        return typeof v === 'function' ? v.bind(t.bot) : v;
      },
    });
  }
  help() { return ''; }                 // HTML-блок для /help ('' — не показывать)
  async handle(cmd, ctx) {}             // команда из this.commands; ctx = { m, g, chat, user, args, thread }
  async onMessage(g, m) {}              // любое сообщение группы, пока функция включена
  onUserSeen(g, u) {}                   // бот впервые увидел пользователя или у него сменилось имя/username
  async tick(g) {}                      // раз в scheduler_interval_sec для каждой активной группы с включённой функцией
  async debug(sub, rest, ctx) { return false; }   // подкоманды /debug; вернуть true, если обработана
  onClockChange(g) {}                   // сменили/сбросили виртуальные часы группы (/debug time)
  onEnable(g) {}                        // функцию включили в группе (/settings ... on) — например, создать папки
  onDisable(g) {}                       // выключили (данные НЕ удаляйте)
  // нажатие inline-кнопки с callback_data вида "f:<name>:<rest>" (в группе). Верните строку — покажется как всплывающее окно.
  async onCallback(cq, g, rest, ctx) {}
}

function loadFeatures(bot) {
  const Ping = require('./ping');
  const Birthdays = require('./birthdays');
  const Holidays = require('./holidays');
  const Documents = require('./documents');
  const Data = require('./data');
  const Menu = require('./menu');
  // const Example = require('./example');       // шаблон новой функции — см. FEATURES.md
  const FEATURES = [Ping, Birthdays, Holidays, Documents, Data, Menu];
  return FEATURES.map(C => new C(bot));
}

module.exports = { Feature, loadFeatures };
