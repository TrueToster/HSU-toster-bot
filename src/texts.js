'use strict';
const HELP_HEAD = `<b>Команды для группы</b> (формат: <code>/команда@{bot} аргументы</code>)`;

const HELP_PING = `<b>📣 Пинг</b>
<code>/ping@{bot} all [текст]</code> — упомянуть всех известных боту участников, по {per} в сообщении.
Бот видит только тех, кто писал в чат или вступал при нём, и админов — отключите у бота Privacy Mode в @BotFather и сделайте его админом, чтобы список был полным.`;

const HELP_BIRTHDAYS = `<b>🎂 Дни рождения</b>
<code>/birthdays@{bot} add @user dd.mm.yyyy "Поздравление"</code> — добавить (год и поздравление необязательны)
<code>/birthdays@{bot} del @user</code> — удалить
<code>/birthdays@{bot} edit @user dd.mm.yyyy "Новое поздравление"</code> — изменить
<code>/birthdays@{bot} info</code> — картинка со всеми днями рождения
<code>/birthdays@{bot} info @user</code> — данные одного человека
<code>/birthdays@{bot} nobd</code> — участники, у которых ещё нет дня рождения
<code>/birthdays@{bot} image_set</code> — фон для картинки (приложите фото к команде или ответьте командой на фото)
<code>/birthdays@{bot} setself dd.mm.yyyy "Поздравление"</code> — задать свою дату
<code>/birthdays@{bot} setchat [id чата]</code> — выбрать чат/тему, куда бот шлёт поздравления (выполнить в нужном чате или теме)
В поздравлении: <code>%user&amp;</code> — упоминание, <code>%age&amp;</code> — сколько исполняется. По умолчанию: «{greet}».
Если у человека не указан @username, а он писал в чате — просто ответьте командой на его сообщение.`;

const HELP_HOLIDAYS = `<b>🎉 Праздники</b> (в {bot} уже есть: Новый год, Старый Новый год, 23 февраля, 8 Марта, 1 апреля, 1 сентября)
<code>/holidays@{bot}</code> — список праздников этой группы (🟢 включён / ⚪ выключен) и их id
<code>/holidays@{bot} on|off id1,id2|all</code> — включить/выключить праздники
<code>/holidays@{bot} add dd.mm "Название" "Поздравление"</code> — добавить свой праздник
<code>/holidays@{bot} edit id "Новое поздравление"</code> — изменить текст (у своих праздников можно и дату: <code>edit c1 05.05 "Текст"</code>)
<code>/holidays@{bot} reset id</code> — вернуть стандартный текст базового праздника
<code>/holidays@{bot} del id</code> — удалить свой праздник
<code>/holidays@{bot} time id ЧЧ:ММ</code> — во сколько поздравлять (<code>default</code> — по умолчанию; у Нового года 00:00, у остальных 09:00)
<code>/holidays@{bot} ping id none|all|@user1 @user2</code> — кого упоминать в поздравлении: никого (по умолчанию) / всех известных боту / выбранных
<code>/holidays@{bot} setchat [id чата]</code> — куда слать поздравления (общий чат с днями рождения)
Менять — владелец группы, разработчик бота и те, кому выдано право <code>holidays_edit</code>.`;

const HELP_CORE = `<b>⚙️ Настройки группы</b> (смотреть может любой; менять — владелец группы и @{dev})
<code>/settings@{bot}</code> — какие функции включены
<code>/settings@{bot} birthdays,ping on|off</code> — включить/выключить функции
Функции: {features}

<b>🔐 Права</b> (только владелец группы и @{dev})
<code>/perms@{bot} право1,право2 add|del @user1 @user2|all</code>
<code>/perms@{bot} list</code> — текущие права
Права: {perms}

<b>🧪 Отладка</b> (владелец и @{dev})
{debug}`;

const DEV_TEXT = `<b>Разработчик</b>
GitHub: {github}
Telegram: {telegram}
Discord: <code>{discord}</code>`;

const EDIT_HELP = `<b>Режим редактирования</b> — «{name}»
Отправляйте строки (можно несколько, каждая с новой строки):
<code>+Ур Цвет Процент Кол-во [Тон Модуль]</code> — добавить
<code>-№ Кол-во</code> — убрать из элемента №
Примеры:
<code>+7 🟣 120 2</code> — ур.7, добыча, 120%, 2 шт.
<code>+7 🟣 120 2 ⚪ 1</code> — то же, с улучшением (⚪/⚫) и модулем №1 этого цвета
<code>-3 1</code> — убрать 1 шт. у элемента №3
Цвета: {colors}
Модули: {modules}
Скриншоты тоже можно слать: режим «{mode}» — найденное на них будет {verb}, затем нажмите «Применить скриншоты».`;

const fmt = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k]);
module.exports = { HELP_HEAD, HELP_PING, HELP_BIRTHDAYS, HELP_HOLIDAYS, HELP_CORE, DEV_TEXT, EDIT_HELP, fmt };
