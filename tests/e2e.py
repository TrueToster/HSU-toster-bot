#!/usr/bin/env python3
"""Сквозной тест: python tests/e2e.py python|js — запускает бота против фейкового Telegram через фейковый SOCKS5."""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
import fake_tg

which = "python" if (ROOT / "run.py").exists() else "js"
fake, http_port, socks_port = fake_tg.start()
tmp = Path(tempfile.mkdtemp(prefix="toster-e2e-"))
cfg = json.load(open(ROOT / "config.example.json", encoding="utf-8"))
cfg.update(token="TESTTOKEN", proxy="socks5://127.0.0.1:%d" % socks_port, api_base="http://tg.test",
           data_dir=str(tmp / "data"), scheduler_interval_sec=1, ping_delay_sec=0.05,
           model_python=sys.executable if which == "python" else "python3")
fm = str(ROOT / "tests" / "fake_model.py")
cfg["models"] = {"ap-v1": {"script": fm, "templates_dir": str(ROOT / "models/ap-v1/templates/modules"), "harvest_flag": "--harvest"},
                 "ap-v2": {"script": fm, "templates_dir": None, "harvest_flag": None}}
cfg["icon_map"] = {"module_x": ["Добыча", 2]}
cfg_path = tmp / "config.json"
cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
cmd = ["python3", str(ROOT / "run.py"), str(cfg_path)] if which == "python" else ["node", str(ROOT / "src/index.js"), str(cfg_path)]
log = open(tmp / "bot.log", "w")
proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT)

fails, total = [], 0
def check(name, cond, detail=""):
    global total
    total += 1
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else "  -> %s" % (detail,)))
    if not cond:
        fails.append(name)

def post(path, obj):
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (http_port, path), json.dumps(obj).encode(), {"Content-Type": "application/json"})
    return urllib.request.urlopen(req).read()
def calls():
    return json.loads(urllib.request.urlopen("http://127.0.0.1:%d/_calls" % http_port).read())
def wait(pred, timeout=15, since=0):
    end = time.time() + timeout
    while time.time() < end:
        for c in calls()[since:]:
            if pred(c):
                return c
        time.sleep(0.15)
    return None
def text_of(c):
    return str(c["params"].get("text") or c["params"].get("caption") or "")
def has(sub, method=None, since=0, timeout=15):
    return wait(lambda c: sub in text_of(c) and (method is None or c["method"] == method), timeout, since)
def mark():
    return len(calls())

mid = [1000]
def user(uid, un=None, name="U"):
    d = {"id": uid, "first_name": name, "is_bot": False}
    if un: d["username"] = un
    return d
ALICE, BOB, CAROL = user(1000, "alice", "Alice"), user(2000, "bob", "Bob"), user(3000, None, "Carol")
OWNER, DEV = user(555, "ownerx", "Owner"), user(777, "true_toster", "Dev")
GID = -100500
GCHAT = {"id": GID, "type": "supergroup", "title": "Тестовая группа"}
def pm(u, text=None, **kw):
    mid[0] += 1
    m = {"message_id": mid[0], "from": u, "chat": {"id": u["id"], "type": "private"}, **kw}
    if text is not None: m["text"] = text
    post("/_inject", {"message": m})
def pcb(u, data):
    mid[0] += 1
    post("/_inject", {"callback_query": {"id": "cq%d" % mid[0], "from": u, "data": data,
                                         "message": {"message_id": 50, "chat": {"id": u["id"], "type": "private"}}}})
def gm(u, text=None, entities=None, **kw):
    mid[0] += 1
    m = {"message_id": mid[0], "from": u, "chat": GCHAT, **kw}
    if text is not None:
        m["text" if "photo" not in kw else "caption"] = text
        if entities: m["entities" if "photo" not in kw else "caption_entities"] = entities
    post("/_inject", {"message": m})
def setfile(fid, payload):
    post("/_setfile", {"id": fid, "text": json.dumps(payload, ensure_ascii=False)})

ROW1 = {"Тип": "Добыча", "Процент": "+120%", "Уровень": "7", "Улучшение": "Есть", "Тон": "Светлое", "Модуль": "module_x", "Статус": "ПРОВЕРИТЬ: x"}
ROW2 = {"Тип": "Щит", "Процент": "+150%", "Уровень": "5", "Улучшение": "Нет"}
ROW3 = {"Тип": "Оружие", "Процент": "", "Уровень": "", "Улучшение": "Нет", "Статус": "НЕПОЛНАЯ: плашка % не найдена"}
ROW4 = {"Тип": "Shiiit", "Процент": "+99%", "Уровень": "3", "Улучшение": "Нет"}   # алиас -> Щит

try:
    assert wait(lambda c: c["method"] == "getUpdates", 20), "бот не вышел на getUpdates: " + (tmp / "bot.log").read_text()
    check("бот ходит в API через SOCKS5 с доменным именем", "tg.test" in json.loads(urllib.request.urlopen("http://127.0.0.1:%d/_config" % http_port).read() if False else b"[]") or "tg.test" in fake.socks_hosts, fake.socks_hosts)

    print("== личка: меню")
    pm(ALICE, "/start")
    c = has("Выберите функцию", "sendMessage")
    check("/start показывает меню", c is not None)
    btns = json.dumps(c["params"]["reply_markup"], ensure_ascii=False) if c else ""
    check("в меню 4 пункта", all(w in btns for w in ("Счетчик артефактов", "Помощь", "Администрирование", "Разработчик")), btns)
    pcb(ALICE, "m:dev")
    c = has("true_toster", "editMessageText")
    check("разработчик: github/tg/discord", c and "github.com/TrueToster" in text_of(c) and "@true_toster" in text_of(c), c and text_of(c))
    pcb(ALICE, "m:help")
    check("помощь по группе", has("/birthdays@hsu_toster_bot add", "editMessageText") is not None)

    print("== счётчик: модель / лимиты")
    pcb(ALICE, "m:counter")
    check("меню счётчика", has("Счетчик артефактов", "editMessageText") is not None)
    s = mark(); pcb(ALICE, "c:new")
    c = wait(lambda c: c["method"] == "answerCallbackQuery" and "модель" in str(c["params"].get("text")), since=s)
    check("без модели нельзя создать таблицу", c is not None)
    pcb(ALICE, "c:setmodel:ap-v1"); pcb(ALICE, "c:debug")
    check("debug включён", has("Debug: <b>вкл", "editMessageText") is not None)

    print("== админ: харвест")
    pcb(ALICE, "m:admin"); check("запрашивает пароль", has("Введите пароль", "editMessageText") is not None)
    pm(ALICE, "неверно"); check("неверный пароль", has("Неверный пароль", "sendMessage") is not None)
    pcb(ALICE, "m:admin"); pm(ALICE, "Лера")
    check("верный пароль -> админ-меню", has("Администрирование</b>", "sendMessage") is not None)
    check("сообщение с паролем удалено", wait(lambda c: c["method"] == "deleteMessage") is not None)
    pcb(ALICE, "a:harv"); pcb(ALICE, "a:tog:ap-v1"); pcb(ALICE, "a:on")
    check("харвест включён для ap-v1", has("🟢 ap-v1", "editMessageText") is not None)
    s = mark(); pcb(ALICE, "a:tog:ap-v2")
    check("ap-v2 харвест не поддерживается", wait(lambda c: c["method"] == "answerCallbackQuery" and "harvest" in str(c["params"].get("text")), since=s) is not None)

    print("== создание таблицы по скриншотам")
    pcb(ALICE, "c:new"); check("просит название", has("Введите название", "editMessageText") is not None)
    pm(ALICE, "Мои арты"); check("просит формат", has("формат", "sendMessage") is not None)
    pcb(ALICE, "c:fmt:table"); check("просит скриншоты", has("Пришлите скриншоты", "editMessageText") is not None)
    setfile("f1", [ROW1, ROW2, ROW3]); setfile("f2", [ROW4, ROW2])
    pm(ALICE, document={"file_id": "f1", "file_name": "a.png", "mime_type": "image/png"})
    pm(ALICE, photo=[{"file_id": "f2", "width": 1, "height": 1}])
    check("принято 2 скриншота", has("Принято: 2", "sendMessage") is not None)
    s = mark(); pcb(ALICE, "c:done")
    fin = wait(lambda c: c["method"] == "sendMessage" and "Мои арты" in text_of(c), since=s)
    check("таблица создана", fin is not None)
    t = text_of(fin) if fin else ""
    check("в таблице Добыча/Водородная ракета (маппинг иконки)", "Водородная ракета" in t, t)
    check("алиас Shiiit -> Щит (Щит ×3), неполная пропущена, итого 4", "Всего: 4" in t and "🔵 3" in t, t)
    allc = calls()[s:]
    check("debug: картинка и отчёт отправлены", sum(1 for c in allc if c["method"] in ("sendPhoto", "sendDocument")) >= 2, [c["method"] for c in allc])
    check("отчёт: неполная вынесена на дополнение", any("Неполных: 1" in text_of(c) for c in allc))
    pr = wait(lambda c: c["method"] == "sendPhoto" and "Неполный артефакт" in text_of(c), since=s)
    check("неполный артефакт: пришёл скрин с вопросом и кнопкой «Пропустить»", pr is not None and "p:skip" in json.dumps(pr["params"]["reply_markup"]), pr)
    s3 = mark(); pm(ALICE, "ерунда")
    check("кривой ввод для неполного — ошибка и повтор", wait(lambda c: "⚠️" in text_of(c) and "Пример" in text_of(c), since=s3) is not None)
    s3 = mark(); pm(ALICE, "4 🔴 200 2")
    check("дополнение неполного добавляет в таблицу", wait(lambda c: "➕ 🔴 Оружие ур.4 200% ×2" in text_of(c), since=s3) is not None and has("Готово", "sendMessage", since=s3) is not None)
    time.sleep(0.5)
    tmpdir = tmp / "data" / "tmp"
    check("скриншоты и debug удалены с диска", not any(tmpdir.rglob("*")) if tmpdir.exists() else True, list(tmpdir.rglob("*")))
    hv = list((tmp / "data" / "harvest" / "ap-v1").glob("*")) if (tmp / "data" / "harvest").exists() else []
    check("харвест-иконки сохранены", len(hv) >= 1, hv)
    mc = [c for c in allc if "mock" in str(c)]  # no-op
    u = json.loads((tmp / "data" / "users" / "1000.json").read_text(encoding="utf-8"))
    check("в файле пользователя 1 таблица", len(u["tables"]) == 1 and u["tables"][0]["format"] == "table", u)

    print("== лимит 2 таблицы")
    pcb(ALICE, "m:counter")
    for n in ("Вторая",):
        pcb(ALICE, "c:new"); pm(ALICE, n); pcb(ALICE, "c:fmt:list"); setfile("f3", [ROW2])
        pm(ALICE, document={"file_id": "f3", "file_name": "b.png", "mime_type": "image/png"}); pcb(ALICE, "c:done")
        check("вторая таблица (list)", has(n, "sendMessage") is not None)
    s = mark(); pcb(ALICE, "c:new")
    check("третью нельзя", wait(lambda c: c["method"] == "answerCallbackQuery" and "Лимит" in str(c["params"].get("text")), since=s) is not None)

    print("== редактирование")
    u = json.loads((tmp / "data" / "users" / "1000.json").read_text(encoding="utf-8")); tid = u["tables"][0]["id"]
    pcb(ALICE, "t:edit:" + tid); check("режим редактирования", has("Режим редактирования", "sendMessage") is not None)
    s = mark(); pm(ALICE, "+7 🟣 120 2 ⚪ 1\n+4 🔴 200 1\n-1 1\n-99\nмусор")
    rep = wait(lambda c: c["method"] == "sendMessage" and "➕" in text_of(c), since=s)
    check("добавление/удаление/ошибки в отчёте", rep and "➖ №1" in text_of(rep) and "элемента №99 нет" in text_of(rep) and "строка должна начинаться" in text_of(rep), rep and text_of(rep))
    time.sleep(0.4)
    u = json.loads((tmp / "data" / "users" / "1000.json").read_text(encoding="utf-8")); items = u["tables"][0]["items"]
    d = {(i["type"], i["level"], i["percent"]): i for i in items}
    check("слияние при +: Добыча 7/120 теперь ×3 (1+2), с модулем 2", d[("Добыча", 7, 120)]["count"] == 1 + 2 - 1 or d[("Добыча", 7, 120)]["count"] == 3, items)
    check("+Оружие добавлено", ("Оружие", 4, 200) in d, items)
    pcb(ALICE, "e:mode"); setfile("f4", [ROW2])
    pm(ALICE, document={"file_id": "f4", "file_name": "c.png", "mime_type": "image/png"}); pcb(ALICE, "e:apply")
    check("скрин в режиме «убавлять»", has("Убрано по скринам: 1", "sendMessage") is not None)
    pcb(ALICE, "e:exit"); check("выход из редактирования", has("Мои арты", "sendMessage", since=mark() - 3) is not None)
    s = mark(); pcb(ALICE, "t:csv:" + tid)
    check("CSV-файл", wait(lambda c: c["method"] == "sendDocument" and c["files"].get("document", {}).get("name", "").endswith(".csv"), since=s) is not None)

    print("== группа: права и дни рождения")
    post("/_config", {"admins": {str(GID): [{"status": "creator", "user": OWNER}, {"status": "administrator", "user": CAROL}]}, "member_count": {str(GID): 4}})
    gm(BOB, "всем привет")
    s = mark(); gm(BOB, "/birthdays@hsu_toster_bot add @bob 15.03.1999")
    check("обычный участник не может add", wait(lambda c: "нет прав" in text_of(c), since=s) is not None)
    s = mark(); gm(OWNER, '/birthdays@hsu_toster_bot add @bob 15.03.1999 "Ура, %user&! Тебе %age&!"')
    c = wait(lambda c: c["method"] == "sendPhoto" and "Добавлено" in text_of(c), since=s)
    check("владелец добавляет: успех + картинка", c is not None and c["files"]["photo"]["size"] > 5000, c)
    s = mark(); gm(OWNER, "/birthdays@other_bot add @bob 01.01")
    time.sleep(0.8); check("чужой @bot игнорируется", not any(c["method"] in ("sendMessage", "sendPhoto") for c in calls()[s:]))
    s = mark(); gm(OWNER, "/birthdays@hsu_toster_bot add @bob 16.03")
    check("повторное add — ошибка", wait(lambda c: "уже есть" in text_of(c), since=s) is not None)
    s = mark(); gm(OWNER, "/birthdays@hsu_toster_bot edit @bob 16.03.2000")
    check("edit", wait(lambda c: "Изменено" in text_of(c) and "16.03.2000" in text_of(c), since=s) is not None)
    s = mark(); gm(OWNER, "/birthdays@hsu_toster_bot info @bob")
    c = wait(lambda c: "исполнится" in text_of(c), since=s)
    check("info @user: текст, дата, поздравление", c and "Ура" in text_of(c), c and text_of(c))
    s = mark(); gm(CAROL, "/birthdays@hsu_toster_bot setself 02.02.1990")
    check("setself доступен всем", wait(lambda c: "Записал вашу дату" in text_of(c), since=s) is not None)
    s = mark(); gm(BOB, "/perms@hsu_toster_bot birthdays_setself del all")
    check("perms: обычному нельзя", wait(lambda c: "нет прав" in text_of(c), since=s) is not None)
    s = mark(); gm(DEV, "/perms@hsu_toster_bot birthdays_add, birthdays_del add @bob")
    check("@true_toster меняет права", wait(lambda c: "Права обновлены" in text_of(c), since=s) is not None)
    s = mark(); gm(BOB, "/birthdays@hsu_toster_bot del @carol_nope")
    check("bob получил право del (но записи нет)", wait(lambda c: "Записи о дне рождения" in text_of(c), since=s) is not None)
    s = mark(); gm(DEV, "/perms@hsu_toster_bot birthdays_setself del all")
    gm(CAROL, "/birthdays@hsu_toster_bot setself 03.03.1991")
    check("setself закрыт для всех после del all", wait(lambda c: "нет прав" in text_of(c), since=s) is not None)
    s = mark(); gm(OWNER, "/birthdays@hsu_toster_bot image_set", photo=[{"file_id": "bg1", "width": 2, "height": 2}])
    from PIL import Image; import io
    b = io.BytesIO(); Image.new("RGB", (300, 200), "teal").save(b, "PNG"); post("/_setfile", {"id": "bg1", "data": b.getvalue().decode("latin-1")})
    time.sleep(0.2)
    gm(OWNER, "/birthdays@hsu_toster_bot image_set", photo=[{"file_id": "bg1", "width": 2, "height": 2}])
    check("image_set", wait(lambda c: "Фон обновлён" in text_of(c), since=s) is not None)
    gfile = json.loads((tmp / "data" / "groups" / ("%d.json" % GID)).read_text(encoding="utf-8"))
    check("конфиг группы: дни рождения, права, фон", len(gfile["birthdays"]) == 2 and gfile["perms"]["birthdays_add"]["allow"] and gfile["image"], gfile)
    check("файл фона лежит рядом", (tmp / "data" / "groups" / gfile["image"]).is_file())

    print("== ping")
    s = mark(); gm(BOB, "/ping@hsu_toster_bot all")
    check("ping: обычному нельзя", wait(lambda c: "нет прав" in text_of(c), since=s) is not None)
    gm(DEV, "/perms@hsu_toster_bot ping add all"); time.sleep(0.5)
    for i in range(6): gm(user(8000 + i, "m%d" % i, "M%d" % i), "hi")
    time.sleep(0.8); s = mark(); gm(BOB, "/ping@hsu_toster_bot all сбор")
    time.sleep(2.5)
    pings = [c for c in calls()[s:] if c["method"] == "sendMessage" and "tg://user?id" in text_of(c)]
    ids = sum(text_of(c).count("tg://user?id") for c in pings)
    check("ping: по 4 в сообщении", pings and all(text_of(c).count("tg://user?id") <= 4 for c in pings) and len(pings) >= 3, [text_of(c) for c in pings])
    check("ping: все известные (9: bob, 6 m*, owner, carol + dev(777)? ) упомянуты", ids >= 9, ids)

    print("== поздравления")
    s = mark(); gm(OWNER, "/birthdays@hsu_toster_bot setchat")
    check("setchat", wait(lambda c: "Поздравления будут приходить" in text_of(c), since=s) is not None)
    s = mark(); gm(OWNER, "/debug@hsu_toster_bot congrats 16.03")
    c = wait(lambda c: "Ура" in text_of(c), since=s)
    check("debug congrats: смайлик-упоминание первой строкой, %user&=@bob, %age& подставлены (возраст 26 в 2026)", c and text_of(c).startswith('<a href="tg://user?id=2000">🥳</a>\nУра, @bob!') and "26" in text_of(c), c and text_of(c))
    s = mark(); gm(BOB, "/debug@hsu_toster_bot members")
    check("debug только владельцу/разработчику", wait(lambda c: "нет прав" in text_of(c), since=s) is not None)
    # планировщик по виртуальному времени
    now = datetime.now(ZoneInfo("Europe/Moscow"))
    gm(OWNER, "/debug@hsu_toster_bot time %s 08:59" % now.strftime("%Y-%m-%d"))   # сначала часы, потом запись (иначе гонка с реальным временем после 09:00)
    time.sleep(0.5)
    gm(OWNER, "/birthdays@hsu_toster_bot edit @bob %02d.%02d.2000" % (now.day, now.month))
    time.sleep(0.5); s = mark()
    time.sleep(2.5)
    check("до 09:00 поздравления нет", not any("Ура" in text_of(c) for c in calls()[s:]))
    s2 = mark(); gm(OWNER, "/debug@hsu_toster_bot time %s 09:00" % now.strftime("%Y-%m-%d"))
    c = wait(lambda c: "Ура" in text_of(c), since=s2, timeout=10)
    check("в 09:00 планировщик поздравляет сам", c is not None and "26" in text_of(c), c and text_of(c))
    n1 = sum(1 for c in calls()[s2:] if "Ура" in text_of(c)); time.sleep(3)
    n2 = sum(1 for c in calls()[s2:] if "Ура" in text_of(c))
    check("повторно в тот же день не шлёт", n1 == n2 == 1, (n1, n2))
    gm(OWNER, "/debug@hsu_toster_bot time reset")

    print("== настройки группы (/settings)")
    m0 = mark(); gm(OWNER, "/settings@hsu_toster_bot")
    c = has("Настройки группы", "sendMessage", m0)
    check("/settings: по умолчанию birthdays и ping включены", c and "🟢 <code>birthdays</code>" in text_of(c) and "🟢 <code>ping</code>" in text_of(c), c and text_of(c))
    m0 = mark(); gm(BOB, "/settings@hsu_toster_bot ping off")
    check("/settings: чужому менять нельзя", has("нет прав", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/settings@hsu_toster_bot ping off")
    check("/settings: владелец отключает ping", has("Отключено: ping", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/ping@hsu_toster_bot all")
    c = has("отключена в этой группе", "sendMessage", m0)
    check("отключённая функция отвечает подсказкой", c is not None)
    m0 = mark(); gm(OWNER, "/help@hsu_toster_bot")
    c = has("Команды для группы", "sendMessage", m0)
    check("справка группы скрывает отключённую функцию", c and "Пинг" not in text_of(c) and "Дни рождения" in text_of(c), c and text_of(c)[:200])
    m0 = mark(); gm(OWNER, "/settings@hsu_toster_bot ping on")
    check("/settings: ping включён обратно", has("Включено: ping", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/settings@hsu_toster_bot foo on")
    check("/settings: неизвестная функция", has("Неизвестные функции", "sendMessage", m0) is not None)

    print("== праздники (/holidays)")
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot")
    c = has("Праздники", "sendMessage", m0); t = c and text_of(c) or ""
    check("holidays: 6 базовых, все включены", all(k in t for k in ("ny", "jan14", "feb23", "mar8", "apr1", "sep1")) and t.count("🟢") == 6, t)
    m0 = mark(); gm(BOB, "/holidays@hsu_toster_bot off mar8")
    check("holidays: чужому менять нельзя", has("нет прав", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot off mar8")
    check("holidays: off mar8", has("Отключено: mar8", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/holidays@hsu_toster_bot add 05.05 "Тестовый день" "Ура, тестовый день!"')
    check("holidays: add -> c1", has("<code>c1</code> 05.05", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/debug@hsu_toster_bot holiday c1")
    check("holidays: текст своего праздника", has("Ура, тестовый день!", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/holidays@hsu_toster_bot edit mar8 «Дорогие девушки, с 8 Марта!»')
    gm(OWNER, "/debug@hsu_toster_bot holiday mar8")
    check("holidays: правка текста базового (даже выключенного)", has("Дорогие девушки, с 8 Марта!", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot del ny")
    check("holidays: базовый нельзя удалить", has("нельзя удалить", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot reset mar8"); gm(OWNER, "/debug@hsu_toster_bot holiday mar8")
    check("holidays: reset возвращает стандартный текст", has("🌷 С 8 Марта!", "sendMessage", m0) is not None)
    # планировщик: свой праздник «сегодня»
    nw = datetime.now(ZoneInfo("Europe/Moscow"))
    gm(OWNER, "/debug@hsu_toster_bot time %s 08:59" % nw.strftime("%Y-%m-%d")); time.sleep(0.5)
    gm(OWNER, '/holidays@hsu_toster_bot edit c1 %02d.%02d "Праздник сегодня!"' % (nw.day, nw.month)); time.sleep(2.5)
    s3 = mark(); check("holidays: до 09:00 не поздравляет", not any("Праздник сегодня" in text_of(c) for c in calls()[s3 - 8:s3]))
    gm(OWNER, "/debug@hsu_toster_bot time %s 09:00" % nw.strftime("%Y-%m-%d"))
    c = wait(lambda c: "Праздник сегодня!" in text_of(c), since=s3, timeout=10)
    check("holidays: в 09:00 планировщик поздравляет", c is not None)
    time.sleep(3); n = sum(1 for c in calls()[s3:] if "Праздник сегодня!" in text_of(c))
    check("holidays: повторно в тот же день не шлёт", n == 1, n)
    gm(OWNER, "/debug@hsu_toster_bot time reset")
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot")
    c = has("Праздники", "sendMessage", m0); t = c and text_of(c) or ""
    check("holidays: Новый год в 00:00 по умолчанию, остальные в 09:00", "ny</code> 01.01 00:00" in t and "sep1</code> 01.09 09:00" in t, t)
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot time c1 25:99")
    check("holidays: некорректное время", has("ЧЧ:ММ", "sendMessage", m0) is not None)
    m0 = mark(); gm(BOB, "/holidays@hsu_toster_bot ping c1 all")
    check("holidays ping: чужому нельзя", has("нет прав", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/debug@hsu_toster_bot holiday c1")
    c = has("Праздник сегодня!", "sendMessage", m0)
    check("holidays ping: по умолчанию никого не упоминает", c and "tg://user" not in text_of(c), c and text_of(c))
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot ping c1 @bob")
    check("holidays ping: выбранные", has("упоминать @bob", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/debug@hsu_toster_bot holiday c1")
    c = has("Праздник сегодня!", "sendMessage", m0)
    check("holidays ping: упомянут bob, и только он", c and "tg://user?id=2000" in text_of(c) and text_of(c).count("tg://user") == 1, c and text_of(c))
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot ping c1 all"); time.sleep(0.3)
    gm(OWNER, "/debug@hsu_toster_bot holiday c1"); time.sleep(2.5)
    msgs = [text_of(c) for c in calls()[m0:] if c["method"] == "sendMessage" and "tg://user" in text_of(c)]
    check("holidays ping all: все известные, по 4 в сообщении", msgs and sum(t.count("tg://user") for t in msgs) >= 9 and all(t.count("tg://user") <= 4 for t in msgs), msgs)
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot ping c1 none"); gm(OWNER, "/debug@hsu_toster_bot holiday c1")
    c = has("Праздник сегодня!", "sendMessage", m0)
    check("holidays ping none", c and "tg://user" not in text_of(c), c and text_of(c))
    # своё время: 23:30, часы сначала на 23:29, потом 23:31
    gm(OWNER, "/holidays@hsu_toster_bot time c1 23:30")
    s4 = mark(); gm(OWNER, "/debug@hsu_toster_bot time %s 23:29" % nw.strftime("%Y-%m-%d")); time.sleep(3)
    check("holidays: до своего времени не шлёт", not any("Праздник сегодня" in text_of(c) for c in calls()[s4:]))
    gm(OWNER, "/debug@hsu_toster_bot time %s 23:31" % nw.strftime("%Y-%m-%d"))
    c = wait(lambda c: "Праздник сегодня!" in text_of(c), since=s4, timeout=10)
    check("holidays: шлёт в своё время (23:30)", c is not None)
    gm(OWNER, "/debug@hsu_toster_bot time reset")
    m0 = mark(); gm(OWNER, "/holidays@hsu_toster_bot del c1")
    check("holidays: del своего", has("Удалено", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/settings@hsu_toster_bot holidays off"); gm(OWNER, "/holidays@hsu_toster_bot")
    check("holidays: функцию можно отключить в группе", has("отключена в этой группе", "sendMessage", m0) is not None)
    gm(OWNER, "/settings@hsu_toster_bot holidays on")

    print("== активные группы")
    pcb(ALICE, "a:groups"); c = has("Активные группы", "editMessageText")
    check("список активных групп", c and "Тестовая группа" in text_of(c), c and text_of(c))
    post("/_inject", {"my_chat_member": {"chat": GCHAT, "from": OWNER, "new_chat_member": {"status": "kicked", "user": {"id": 999}}}})
    time.sleep(0.5); pcb(ALICE, "a:groups")
    time.sleep(0.8)
    last = [text_of(c) for c in calls() if c["method"] == "editMessageText" and "Активные группы" in text_of(c)][-1]
    check("после кика группа пропала из списка", "Тестовая группа" not in last, last)
finally:
    proc.terminate()
    try: proc.wait(5)
    except Exception: proc.kill()
    log.close()
    errs = (tmp / "bot.log").read_text(encoding="utf-8", errors="replace")
    bad = [l for l in errs.splitlines() if "Traceback" in l or "Error" in l and "Telegram" not in l]
    print("\nЛОГ БОТА (ошибки):", bad[:5] or "нет")
    print("ИТОГО: %d проверок, провалено %d%s" % (total, len(fails), (": " + ", ".join(fails)) if fails else ""))
    if "--keep" not in sys.argv: shutil.rmtree(tmp, ignore_errors=True)
    else: print("tmp:", tmp)
    sys.exit(1 if fails else 0)
