'use strict';
const GROUP_HELP = `<b>Команды для группы</b> (формат: <code>/команда@{bot} аргументы</code>)

<b>Пинг</b>
<code>/ping@{bot} all [текст]</code> — упомянуть всех известных боту участников, по {per} в сообщении.
Бот видит только тех, кто писал в чат или вступал при нём, и админов — отключите у бота Privacy Mode в @BotFather и сделайте его админом, чтобы список был полным.

<b>Дни рождения</b>
<code>/birthdays@{bot} add @user dd.mm.yyyy "Поздравление"</code> — добавить (год и поздравление необязательны)
<code>/birthdays@{bot} del @user</code> — удалить
<code>/birthdays@{bot} edit @user dd.mm.yyyy "Новое поздравление"</code> — изменить
<code>/birthdays@{bot} info</code> — картинка со всеми днями рождения
<code>/birthdays@{bot} info @user</code> — данные одного человека
<code>/birthdays@{bot} image_set</code> — фон для картинки (приложите фото к команде или ответьте командой на фото)
<code>/birthdays@{bot} setself dd.mm.yyyy "Поздравление"</code> — задать свою дату
<code>/birthdays@{bot} setchat [id чата]</code> — выбрать чат/тему, куда бот шлёт поздравления (выполнить в нужном чате или теме)
В поздравлении: <code>%user&amp;</code> — упоминание, <code>%age&amp;</code> — сколько исполняется. По умолчанию: «{greet}».
Если у человека не указан @username, а он писал в чате — просто ответьте командой на его сообщение.

<b>Права</b> (только владелец группы и @{dev})
<code>/perms@{bot} право1,право2 add|del @user1 @user2|all</code>
<code>/perms@{bot} list</code> — текущие права
Права: {perms}

<b>Отладка</b> (владелец и @{dev})
<code>/debug@{bot} congrats [dd.mm|all]</code> — прямо сейчас отправить поздравления за дату
<code>/debug@{bot} time 2026-12-31 08:59</code> — виртуальные часы для этой группы (<code>reset</code> — сбросить)
<code>/debug@{bot} members</code> — кого бот знает в этой группе
<code>/debug@{bot} dump</code> — конфиг группы файлом`;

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
module.exports = { GROUP_HELP, DEV_TEXT, EDIT_HELP, fmt };
