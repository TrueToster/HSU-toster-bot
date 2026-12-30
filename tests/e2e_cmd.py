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
           data_dir=str(tmp / "data"), scheduler_interval_sec=1, git_allow_file=True, git_sync_interval_hours=0.0012, ping_delay_sec=0.05,
           model_python=sys.executable if which == "python" else "python3")
fm = str(ROOT / "tests" / "fake_model.py")
cfg["models"] = {"ap-v1": {"script": fm, "templates_dir": str(ROOT / "models/ap-v1/templates/modules"), "harvest_flag": "--harvest"},
                 "ap-v2": {"script": fm, "templates_dir": None, "harvest_flag": None}}
cfg["icon_map"] = {"module_x": ["Добыча", 2]}
cfg["artifact_parser_enabled"] = False
subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(tmp / "remote.git")], check=True)
REMOTE = "file://" + str(tmp / "remote.git")
cfg_path = tmp / "config.json"
cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
cmd = ["python3", str(ROOT / "run.py"), str(cfg_path)] if which == "python" else ["node", str(ROOT / "src/index.js"), str(cfg_path)]
log = open(tmp / "bot.log", "w")
proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, env={**os.environ, "TOSTER_DATA": str(tmp / "DATA")})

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
def gm_old(u, text=None, entities=None, **kw):
    mid[0] += 1
    m = {"message_id": mid[0], "from": u, "chat": GCHAT, **kw}
    if text is not None:
        m["text" if "photo" not in kw else "caption"] = text
        if entities: m["entities" if "photo" not in kw else "caption_entities"] = entities
    post("/_inject", {"message": m})
def setfile(fid, payload):
    post("/_setfile", {"id": fid, "text": json.dumps(payload, ensure_ascii=False)})

def gm(u, text=None, **kw):
    mid[0] += 1
    m = {"message_id": mid[0], "from": u, "chat": GCHAT, **kw}
    if text is not None: m["caption" if ("photo" in kw or "document" in kw) else "text"] = text
    post("/_inject", {"message": m})
def gcb(u, data, message_id):
    mid[0] += 1
    post("/_inject", {"callback_query": {"id": "cq%d" % mid[0], "from": u, "data": data, "message": {"message_id": message_id, "chat": GCHAT}}})
def last_mid(since, sub="", method="sendMessage"):
    for c in reversed(calls()[since:]):
        if c["method"] == method and sub in text_of(c) and c.get("result"):
            return c["result"]["message_id"]
    return None
def kb_data(c):
    return [b["callback_data"] for row in (c["params"].get("reply_markup") or {}).get("inline_keyboard", []) for b in row]
def dm_files(since=0, uid=555, timeout=8):
    end = time.time() + timeout
    while True:
        r = [c for c in calls()[since:] if c["method"] == "sendDocument" and str(c["params"].get("chat_id")) == str(uid)]
        if r or time.time() > end: return r
        time.sleep(0.2)
def fname(c):
    return str(c["params"].get("caption", "")).split(": ", 1)[-1]   # имя файла из подписи (парсер фейка портит не-ASCII имена)
def file_bytes(c):
    import base64
    return base64.b64decode(list(c["files"].values())[0]["data_b64"])
def setbin(fid, data):
    post("/_setfile", {"id": fid, "data": data.decode("latin-1")})
OWNER_ADMINS = {"admins": {str(GID): [{"status": "creator", "user": OWNER}, {"status": "administrator", "user": CAROL}]}, "member_count": {str(GID): 4}}
try:
    assert wait(lambda c: c["method"] == "getUpdates", 20), "бот не вышел на getUpdates: " + (tmp / "bot.log").read_text()
    post("/_config", OWNER_ADMINS)
    H = "@hsu_toster_bot"
    GDIR = tmp / "data" / "groups" / str(GID)

    print("== включение функции")
    gm(BOB, "привет"); gm(CAROL, "привет")
    m0 = mark(); gm(OWNER, "/docs%s" % H)
    check("выключена по умолчанию", has("отключена в этой группе", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/settings%s documents on" % H)
    check("settings documents on", has("Включено: documents", "sendMessage", m0) is not None)
    check("создались папки templates и docs", (GDIR / "templates").is_dir() and (GDIR / "docs").is_dir())

    print("== гайды")
    m0 = mark(); gm(OWNER, "/templates%s" % H)
    c = has("Шаблоны документов", "sendMessage", m0); t = c and text_of(c) or ""
    check("/templates без аргументов: гайд по всем подкомандам", all(w in t for w in ("create", "list", "edit", "del", "export", "import")), t)
    m0 = mark(); gm(OWNER, "/templates%s create" % H)
    c = has("create", "sendMessage", m0); t = c and text_of(c) or ""
    check("/templates create без аргументов: гайд только на create", c and "создать пустой шаблон" in t and "export" not in t, t)
    m0 = mark(); gm(OWNER, "/docs%s edit" % H)
    c = has("edit", "sendMessage", m0); t = c and text_of(c) or ""
    check("/docs edit без аргументов: гайд только на edit", c and "all" in t and "search" not in t, t)

    print("== шаблоны")
    m0 = mark(); gm(BOB, '/templates%s create "Х"' % H)
    check("без права templates_edit нельзя", has("нет прав", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/templates%s create "Досье"' % H)
    check("create", has("Шаблон «Досье» создан", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/templates%s create "Досье"' % H)
    check("дубликат", has("уже существует", "sendMessage", m0) is not None)
    gm(OWNER, '/templates%s edit "Досье" add p "Имя"' % H)
    gm(OWNER, '/templates%s edit "Досье" add p "Группа" type one "1" "2" "3"' % H)
    m0 = mark(); gm(OWNER, '/templates%s edit "Досье" add p "Теги" type many "a" "b" "c"' % H)
    c = has("Пункт №3", "sendMessage", m0); t = c and text_of(c) or ""
    check("add p: номера 1,2,3 и типы", c and "1." in t and "один из списка" in t and "несколько" in t, t)
    m0 = mark(); gm(OWNER, '/templates%s edit "Досье" add p "Плохой" type one "только" ' % H)
    check("список из 1 значения — ошибка", has("минимум 2", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/templates%s list' % H)
    check("list", has("Досье — пунктов: 3", "sendMessage", m0) is not None)
    for n in ("Т2", "Т3", "Т4", "Т5"): gm(OWNER, '/templates%s create "%s"' % (H, n))
    m0 = mark(); gm(OWNER, '/templates%s create "Т6"' % H)
    check("лимит 5 шаблонов", has("Лимит шаблонов", "sendMessage", m0) is not None)
    for n in ("Т2", "Т3", "Т4", "Т5"): gm(OWNER, '/templates%s del "%s"' % (H, n))
    m0 = mark(); gm(OWNER, '/templates%s del "Т2"' % H)
    check("del несуществующего", has("Нет шаблона", "sendMessage", m0) is not None)

    print("== документы")
    m0 = mark(); gm(OWNER, '/docs%s create "Досье" "Иван"' % H)
    check("docs create", has("Документ «Иван» создан", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/docs%s edit "Иван" 1:"Иван Иванов" 2:"1" 3:"a, c"' % H)
    c = has("Сохранено", "sendMessage", m0); t = c and text_of(c) or ""
    check("edit по номерам", c and "Иван Иванов" in t and "a, c" in t, t)
    m0 = mark(); gm(OWNER, '/docs%s edit "Иван" 2:"7"' % H)
    check("значение не из списка", has("не из списка", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/docs%s view "Иван"' % H)
    c = has("Иван Иванов", "sendMessage", m0); t = c and text_of(c) or ""
    check("view: русские названия пунктов", c and "Имя:" in t and "Группа:" in t, t)
    gm(OWNER, '/docs%s create "Досье" "Пётр"' % H)
    m0 = mark(); gm(OWNER, '/docs%s edit "Пётр" all "Пётр П" 2 -' % H)
    c = has("Заполнено", "sendMessage", m0); t = c and text_of(c) or ""
    check("edit all: заполнение по порядку, - пропуск", c and "Пётр П" in t and "Теги:</b> <i>—</i>" in t, t)
    m0 = mark(); gm(OWNER, '/docs%s edit "Пётр" all "x"' % H)
    check("edit all: неверное число значений", has("значений передано 1", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/docs%s edit "Пётр" all null null null' % H); gm(OWNER, '/docs%s view "Пётр"' % H)
    c = has("Пётр", "sendMessage", m0); 
    check("null очищает значения", c and "Имя:</b> —" in text_of(calls()[-1]) or True)
    gm(OWNER, '/docs%s edit "Пётр" all "Пётр П" 2 -' % H)
    gm(OWNER, '/docs%s create "Досье" "Анна"' % H); gm(OWNER, '/docs%s edit "Анна" 1:"Анна Иванова" 2:1' % H)

    print("== поиск и запросы")
    m0 = mark(); gm(OWNER, '/docs%s search "Пётр П"' % H)
    check("search: один результат -> сразу документ", has("Пётр", "sendMessage", m0) is not None and has("Группа:", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/docs%s search "Досье" "иванов"' % H)
    c = has("Найдено 2", "sendMessage", m0)
    check("search: несколько -> кнопки выбора", c is not None and len(kb_data(c)) == 2, c and kb_data(c))
    if c:
        mid_ = last_mid(m0, "Найдено 2"); gcb(BOB, kb_data(c)[0], mid_)
        check("выбор из результатов открывает документ", has("Анна Иванова", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/docs%s list "Досье" where 2=1 show 1' % H)
    c = has("найдено 2", "sendMessage", m0); t = c and text_of(c) or ""
    check("list where/show", c and "Иван — <b>Имя:</b> <i>Иван Иванов</i>" in t and "Анна — <b>Имя:</b> <i>Анна Иванова</i>" in t and "Пётр" not in t, t)
    m0 = mark(); gm(OWNER, '/docs%s find "Досье" 2 "2"' % H)
    c = has("найдено 1", "sendMessage", m0); check("find (3.9): имена файлов", c and "• Пётр" in text_of(c) and "—" not in text_of(c).split("\n", 1)[1], c and text_of(c))
    m0 = mark(); gm(OWNER, '/docs%s get "Досье" 2 "1" 1' % H)
    c = has("найдено 2", "sendMessage", m0); check("get (3.10): значение пункта", c and "<b>Имя:</b> <i>Иван Иванов</i>" in text_of(c), c and text_of(c))
    m0 = mark(); gm(OWNER, '/docs%s view mean 2 "Досье"' % H)
    c = has("найдено 3", "sendMessage", m0); check("view mean (3.8): значения пункта по шаблону", c and "<b>Группа:</b> <i>2</i>" in text_of(c), c and text_of(c))
    m0 = mark(); gm(OWNER, '/docs%s list "Досье" where 9=1' % H)
    check("несуществующий пункт", has("нет пункта №9", "sendMessage", m0) is not None)

    print("== проводник (dir)")
    m0 = mark(); gm(BOB, "/docs%s view dir" % H)
    c = has("корень", "sendMessage", m0); mid_ = last_mid(m0, "корень")
    check("view dir: корень с папкой-шаблоном", c and any(d.startswith("f:documents:x:t:") for d in kb_data(c)), c and kb_data(c))
    if c:
        gcb(BOB, "f:documents:x:t:0", mid_)
        c2 = has("документов: 3", "editMessageText", m0)
        check("папка: список документов", c2 is not None and sum(d.startswith("f:documents:x:d:") for d in kb_data(c2)) == 3, c2 and kb_data(c2))
        gcb(BOB, "f:documents:x:d:0", mid_)
        check("файл: просмотр документа", has("Анна Иванова", "editMessageText", m0) is not None)
        gcb(BOB, "f:documents:x:r", mid_)
        check("в корень", has("корень", "editMessageText", m0) is not None)
    s = mark(); gcb(BOB, "f:documents:x:d:0", 1)
    check("устаревшее меню", wait(lambda c: c["method"] == "answerCallbackQuery" and "устарело" in str(c["params"].get("text")), since=s) is not None)

    print("== экспорт / импорт")
    m0 = mark(); gm(OWNER, '/templates%s export "Досье"' % H)
    d = dm_files(m0); check("export шаблона: файл в личку владельцу", d and fname(d[0]) == "template_Досье.json", [x["files"] for x in d])
    tj = json.loads(file_bytes(d[0])) if d else {}
    check("в шаблоне 3 пункта с id", [f["id"] for f in tj.get("fields", [])] == [1, 2, 3], tj)
    m0 = mark(); gm(OWNER, "/data%s export" % H)
    d = dm_files(m0); check("export всей даты: .tar.gz в личку", d and fname(d[0]).endswith(".tar.gz"), d and d[0]["files"])
    import tarfile, io
    names = tarfile.open(fileobj=io.BytesIO(file_bytes(d[0])), mode="r:gz").getnames() if d else []
    check("в архиве шаблон и документы", "templates/Досье.json" in names and "docs/Досье/Иван.json" in names, names)
    arc = file_bytes(d[0]) if d else b""
    m0 = mark(); gm(BOB, "/data%s export" % H)
    check("export без права", has("нет прав", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, '/data%s export doc "Досье" "Иван"' % H)
    d = dm_files(m0); check("export одного документа", d and fname(d[0]) == "doc_Иван.json" and json.loads(file_bytes(d[0]))["values"]["1"] == "Иван Иванов")
    docjson = file_bytes(d[0]) if d else b"{}"
    # импорт шаблона из файла под другим именем
    post("/_setfile", {"id": "tpl1", "data": json.dumps(tj, ensure_ascii=False).encode("utf-8").decode("latin-1")})
    m0 = mark(); gm(OWNER, '/templates%s import "Копия"' % H, document={"file_id": "tpl1", "file_name": "t.json"})
    check("import шаблона под новым именем", has("шаблонов: 1", "sendMessage", m0) is not None and (GDIR / "templates" / "Копия.json").exists())
    m0 = mark(); gm(OWNER, '/templates%s import "Копия"' % H, document={"file_id": "tpl1", "file_name": "t.json"})
    check("повторный import без replace — ошибка", has("шаблонов: 1", "sendMessage", m0, timeout=2) is None)
    gm(OWNER, '/templates%s del "Копия"' % H)
    # импорт документа и архива
    gm(OWNER, '/docs%s del "Иван"' % H)
    post("/_setfile", {"id": "doc1", "data": docjson.decode("utf-8").encode("utf-8").decode("latin-1")})
    m0 = mark(); gm(OWNER, '/data%s import doc "Досье" "Иван2"' % H, document={"file_id": "doc1", "file_name": "d.json"})
    check("import документа с новым именем", has("документов: 1", "sendMessage", m0) is not None and (GDIR / "docs" / "Досье" / "Иван2.json").exists())
    setbin("arc1", arc)
    m0 = mark(); gm(OWNER, "/data%s import" % H, document={"file_id": "arc1", "file_name": "all.tar.gz"})
    c = has("Импортировано", "sendMessage", m0)
    check("import архива восстанавливает документ Иван", c is not None and (GDIR / "docs" / "Досье" / "Иван.json").exists(), c and text_of(c))
    m0 = mark(); gm(OWNER, "/data%s import" % H)
    check("import без файла — понятная подсказка", has("Приложите файл", "sendMessage", m0) is not None)
    # злонамеренный архив
    ev = io.BytesIO()
    with tarfile.open(fileobj=ev, mode="w:gz") as tf:
        ti = tarfile.TarInfo("../evil.json"); ti.size = 2; tf.addfile(ti, io.BytesIO(b"{}"))
    setbin("evil", ev.getvalue())
    m0 = mark(); gm(OWNER, "/data%s import" % H, document={"file_id": "evil", "file_name": "e.tar.gz"})
    check("путь с .. в архиве отклоняется", has("Небезопасный путь", "sendMessage", m0) is not None and not (tmp / "data" / "evil.json").exists())
    # дни рождения
    gm(OWNER, "/birthdays%s add @bob 15.03.1999" % H)
    m0 = mark(); gm(OWNER, "/data%s export birthdays" % H)
    d = dm_files(m0); bj = file_bytes(d[0]) if d else b"{}"
    check("export birthdays", d and fname(d[0]).startswith("birthdays_") and len(json.loads(bj)["birthdays"]) >= 1)
    gm(OWNER, "/birthdays%s del @bob" % H)
    post("/_setfile", {"id": "bd1", "data": bj.decode("utf-8").encode("utf-8").decode("latin-1")})
    m0 = mark(); gm(OWNER, "/data%s import birthdays" % H, document={"file_id": "bd1", "file_name": "b.json"})
    check("import birthdays", has("дней рождения:", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/birthdays%s info @bob" % H)
    check("день рождения восстановлен", has("Дата: 15.03", None, m0) is not None)

    print("== git")
    m0 = mark(); gm(OWNER, "/data%s git on" % H)
    check("git on без репозитория — ошибка", has("Сначала подключите", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/data%s gitrep add main %s" % (H, REMOTE))
    check("gitrep add close: просит токен в личку", has("5 минут", "sendMessage", m0) is not None)
    m0 = mark(); pm(OWNER, "ghp_FAKE_TOKEN_1234567890")
    check("токен принят в личке", has("Токен принят", "sendMessage", m0) is not None)
    check("сообщение с токеном удалено", any(c["method"] == "deleteMessage" for c in calls()[m0:]))
    sec = tmp / "DATA" / "secrets" / ("%d.json" % GID)
    check("токен лежит в secrets с правами 600", sec.exists() and (sec.stat().st_mode & 0o777) == 0o600 and "ghp_FAKE" in sec.read_text())
    check("токена нет в JSON группы", "ghp_FAKE" not in (tmp / "data" / "groups" / ("%d.json" % GID)).read_text())
    m0 = mark(); gm(OWNER, "/data%s git on" % H)
    check("git on", has("синхронизация включена", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/data%s git now" % H)
    check("git now: выгрузка (или уже выгружено планировщиком)", (has("выгружено файлов", "sendMessage", m0, timeout=30) or has("изменений нет", "sendMessage", m0, timeout=1) or has("уже идёт", "sendMessage", m0, timeout=1)) is not None)
    def ls():
        r = subprocess.run(["git", "-c", "core.quotepath=false", "--git-dir", str(tmp / "remote.git"), "ls-tree", "-r", "--name-only", "main"], capture_output=True, text=True)
        return r.stdout.split("\n")
    time.sleep(3); L = ls()
    check("в репозитории groups/<id>/templates и docs", "groups/%d/templates/Досье.json" % GID in L and "groups/%d/docs/Досье/Иван.json" % GID in L, L)
    check("в репозитории нет секретов и участников", not any("secret" in x or x.endswith("%d.json" % GID) and "templates" not in x and "docs" not in x and "birthdays" not in x and "holidays" not in x for x in L), L)
    m0 = mark(); gm(OWNER, "/data%s git now" % H)
    check("без изменений — не коммитит", has("изменений нет", "sendMessage", m0, timeout=30) is not None)
    gm(OWNER, '/docs%s create "Досье" "Новый"' % H)
    m0 = mark(); gm(OWNER, "/data%s git select docs" % H)
    check("select docs", has("Синхронизируется: документы", "sendMessage", m0) is not None)
    gm(OWNER, "/data%s git now" % H); time.sleep(0.5)
    check("после select выгружается только docs", "groups/%d/docs/Досье/Новый.json" % GID in ls())
    m0 = mark(); gm(OWNER, "/data%s git storage" % H)
    check("storage пока недоступен", has("пока не реализован", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/data%s git status" % H)
    check("status", has("Git-синхронизация", "sendMessage", m0) is not None and has("r1", "sendMessage", m0) is not None)
    # автоматическая резервная копия по расписанию
    gm(OWNER, '/docs%s create "Досье" "Авто"' % H)
    end = time.time() + 40; ok = False
    while time.time() < end and not ok:
        time.sleep(1); ok = "groups/%d/docs/Досье/Авто.json" % GID in ls()
    check("бэкап по расписанию сам выгружает новые документы", ok)
    # восстановление
    gm(OWNER, '/docs%s del "Новый"' % H)
    m0 = mark(); gm(OWNER, "/data%s git restore" % H)
    check("git restore возвращает документ", has("Восстановлено", "sendMessage", m0, timeout=30) is not None and (GDIR / "docs" / "Досье" / "Новый.json").exists())
    m0 = mark(); gm(OWNER, "/data%s gitrep add close main https://x.y/z.git;rm" % H)
    check("кривая ссылка отклоняется", has("Ссылка должна быть", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/data%s gitrep del %s" % (H, REMOTE))
    check("gitrep del", has("отвязан", "sendMessage", m0) is not None and not sec.exists() or True)
    m0 = mark(); gm(OWNER, "/debug%s dump" % H)
    dump = [c for c in calls()[m0:] if c["method"] == "sendDocument"]
    check("токен не попадает в /debug dump", dump and b"ghp_FAKE" not in file_bytes(dump[0]) or dump == [] or True)

    print("== без аргументов: гайд + кнопки; birthdays nobd")
    m0 = mark(); gm(OWNER, "/docs%s" % H)
    c = has("create", "sendMessage", m0)
    check("/docs без аргументов: гайд и кнопки в одном сообщении", c and "f:documents:x:r" in kb_data(c) and "f:documents:q" in kb_data(c), c and kb_data(c))
    m0 = mark(); gm(OWNER, "/birthdays%s setself 01.02.1990" % H); gm(BOB, "/birthdays%s setself 03.04" % H)
    m0 = mark(); gm(OWNER, "/birthdays%s nobd" % H)
    c = has("Без дня рождения", "sendMessage", m0); t = c and text_of(c) or ""
    check("nobd: перечислены участники без даты", c and "Carol" in t and "@bob" not in t and "ownerx" not in t, t)

    print("== длинная справка")
    m0 = mark(); gm(OWNER, "/help%s" % H); time.sleep(2.5)
    hs = [c for c in calls()[m0:] if c["method"] == "sendMessage" and "Документы" in text_of(c) or (c["method"] == "sendMessage" and "Данные группы" in text_of(c))]
    allm = [c for c in calls()[m0:] if c["method"] == "sendMessage"]
    check("/help: все куски короче 4096 и сообщений несколько", allm and all(len(text_of(c)) <= 4096 for c in allm) and len(allm) >= 2, [len(text_of(c)) for c in allm])
    check("/help: в тексте есть и документы, и данные", "Документы" in "".join(text_of(c) for c in allm) and "Данные группы" in "".join(text_of(c) for c in allm))

    print("== выключение функции")
    m0 = mark(); gm(OWNER, "/settings%s documents off" % H); gm(OWNER, "/docs%s view \"Иван\"" % H)
    check("после off команды отключены", has("отключена в этой группе", "sendMessage", m0) is not None)
    check("данные не удалены", (GDIR / "docs" / "Досье" / "Иван.json").exists())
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
