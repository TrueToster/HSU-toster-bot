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

    print("== включение и меню")
    gm(BOB, "привет"); gm(CAROL, "привет")
    m0 = mark(); gm(OWNER, "/docs%s" % H)
    check("выключена по умолчанию", has("отключена в этой группе", "sendMessage", m0) is not None)
    m0 = mark(); gm(OWNER, "/menu%s" % H)
    c = has("Меню", "sendMessage", m0); MENU = last_mid(m0, "Меню")
    check("/menu: кнопки разделов", c and {"f:documents:m", "f:documents:tm", "f:data:m", "f:menu:s"} <= set(kb_data(c)), c and kb_data(c))
    m0 = mark(); gcb(BOB, "f:menu:t:documents", MENU)
    check("не-владелец не меняет функции", has("владелец", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:menu:t:documents", MENU)
    c = has("Функции группы", "editMessageText", m0)
    check("кнопкой включили documents", c and "🟢 documents" in str(c["params"]["reply_markup"]), c and text_of(c))
    check("создались папки", (GDIR / "templates").is_dir() and (GDIR / "docs").is_dir())
    m0 = mark(); gcb(OWNER, "f:menu:help", MENU)
    check("справка из меню", has("Документы", "editMessageText", m0) is not None)

    print("== шаблоны кнопками")
    m0 = mark(); gm(OWNER, "/templates%s" % H)
    c = has("Шаблоны", "sendMessage", m0); P = last_mid(m0, "Шаблоны")
    check("/templates открывает панель", c and "f:documents:tn" in kb_data(c), c and kb_data(c))
    m0 = mark(); gcb(BOB, "f:documents:tn", P)
    check("без права templates_edit нельзя", has("Нет прав", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:documents:tn", P)
    check("бот спрашивает название", has("название нового шаблона", "sendMessage", m0) is not None)
    m1 = mark(); gm(OWNER, "Досье")
    c = has("Досье", "editMessageText", m1)
    check("шаблон создан, открыт экран шаблона", c and "Пунктов пока нет" in text_of(c) and "f:documents:af" in kb_data(c), c and text_of(c))
    check("ответ пользователя удалён", has("", "deleteMessage", m1) is not None)
    def add_field(label, kind, values=None):
        m0 = mark(); gcb(OWNER, "f:documents:af", P); has("название пункта", "sendMessage", m0)
        m1 = mark(); gm(OWNER, label); has("какой тип", "editMessageText", m1)
        m2 = mark(); gcb(OWNER, "f:documents:afk:" + kind, P)
        if values:
            has("допустимые значения", "sendMessage", m2); m3 = mark(); gm(OWNER, values); return has("Пункт", "editMessageText", m3) or has("1.", "editMessageText", m3)
        return has("Досье", "editMessageText", m2)
    add_field("Имя", "text"); add_field("Группа", "one", "1, 2, 3")
    c = add_field("Теги", "many", "a, b, c"); t = c and text_of(c) or ""
    check("пункты 1,2,3 с типами", c and "1." in t and "Группа" in t and "один из списка" in t and "несколько" in t, t)
    sp_path = GDIR / "templates" / "Досье.json"
    check("шаблон на диске", sp_path.exists() and len(json.loads(sp_path.read_text(encoding="utf-8"))["fields"]) == 3)
    m0 = mark(); gcb(OWNER, "f:documents:af", P); has("название пункта", "sendMessage", m0)
    gm(OWNER, "Плохой"); gcb(OWNER, "f:documents:afk:one", P)
    m1 = mark(); gm(OWNER, "только"); 
    check("список из 1 значения — повторный вопрос", has("минимум 2", "sendMessage", m1) is not None)
    m1 = mark(); gm(OWNER, "x, y")
    check("после исправления пункт добавлен", has("Плохой", "editMessageText", m1) is not None)
    m0 = mark(); gcb(OWNER, "f:documents:df", P)
    c = has("Какой пункт удалить", "editMessageText", m0)
    check("удаление пункта: список кнопок", c and "f:documents:df1:4" in kb_data(c), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:documents:df1:4", P)
    check("пункт удалён", has("Пункт №4 удалён", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:documents:tm", P)
    c = has("Шаблоны", "editMessageText", m0)
    check("список шаблонов, 1/5", c and "1/5" in text_of(c), c and text_of(c))

    print("== новый документ кнопками")
    m0 = mark(); gm(OWNER, "/docs%s" % H)
    c = has("Документы", "sendMessage", m0); D = last_mid(m0, "Документы")
    check("/docs: главное меню", c and {"f:documents:nd", "f:documents:x:r", "f:documents:q"} <= set(kb_data(c)), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:documents:nd", D)
    check("шаблон один — выбор пропущен, сразу спрашивает название", has("как назвать документ", "sendMessage", m0) is not None)
    m1 = mark(); gm(OWNER, "Иван")
    c = has("пункт 1/3", "editMessageText", m1)
    check("мастер: пункт 1/3 (текст)", c is not None and has("значение", "sendMessage", m1) is not None, c and text_of(c))
    m1 = mark(); gm(OWNER, "Иван Иванов")
    c = has("пункт 2/3", "editMessageText", m1)
    check("мастер: пункт 2/3 — кнопки значений", c and "f:documents:fv:0" in kb_data(c) and "f:documents:fs" in kb_data(c), c and kb_data(c))
    m0 = mark(); gcb(BOB, "f:documents:fv:1", D)
    check("чужие кнопки мастера не работают", has("другого пользователя", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:documents:fv:1", D)
    c = has("пункт 3/3", "editMessageText", m0)
    check("мастер: пункт 3/3 — множественный выбор", c and "f:documents:ft:0" in kb_data(c) and "f:documents:fd" in kb_data(c), c and kb_data(c))
    gcb(OWNER, "f:documents:ft:0", D); time.sleep(0.7); m0 = mark(); gcb(OWNER, "f:documents:ft:2", D)
    c = has("пункт 3/3", "editMessageText", m0)
    check("отметки ✅ видны", c and "✅ a" in str(c["params"]["reply_markup"]) and "✅ c" in str(c["params"]["reply_markup"]), c and str(c["params"]["reply_markup"])[:300])
    m0 = mark(); gcb(OWNER, "f:documents:fd", D)
    c = has("Иван Иванов", "editMessageText", m0); t = c and text_of(c) or ""
    check("итог: документ показан", c and "<b>2. Группа:</b> <i>2</i>" in t, t)
    check("значения на диске", json.loads((GDIR / "docs" / "Досье" / "Иван.json").read_text(encoding="utf-8"))["values"] == {"1": "Иван Иванов", "2": "2", "3": ["a", "c"]})
    check("есть кнопки правки/удаления/экспорта", c and {"f:documents:fa", "f:documents:fp", "f:documents:dd", "f:documents:de"} <= set(kb_data(c)), c and kb_data(c))

    print("== правка одного пункта, ошибки ввода")
    DOC = last_mid(m0, "Иван", "editMessageText") or D
    m0 = mark(); gcb(OWNER, "f:documents:fp", D)
    c = has("Какой пункт изменить", "editMessageText", m0)
    check("выбор пункта", c and "f:documents:fp1:1" in kb_data(c), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:documents:fp1:1", D); has("значение", "sendMessage", m0)
    m1 = mark(); gm(OWNER, "Пётр Петров")
    c = has("Пётр Петров", "editMessageText", m1)
    check("значение пункта изменено", c is not None)
    m0 = mark(); gcb(OWNER, "f:documents:fp1:2", D); has("пункт 1/1", "editMessageText", m0); m1 = mark(); gcb(OWNER, "f:documents:fc", D)
    c = has("Иван" if False else "Группа", "editMessageText", m1)
    time.sleep(0.8)
    check("очистка значения (null)", json.loads((GDIR / "docs" / "Досье" / "Иван.json").read_text(encoding="utf-8"))["values"]["2"] is None)

    print("== поиск и проводник")
    for nm in ("Анна", "Борис"):
        m0 = mark(); gcb(OWNER, "f:documents:nd", D); has("как назвать", "sendMessage", m0)
        gm(OWNER, nm); has("пункт 1/3", "editMessageText", m0)
        gm(OWNER, nm + " Тестова"); time.sleep(0.5); gcb(OWNER, "f:documents:fv:0", D); time.sleep(0.5)
        gcb(OWNER, "f:documents:fd", D); time.sleep(0.5)
    m0 = mark(); gcb(OWNER, "f:documents:q", D)
    c = has("Поиск: «Досье»", "editMessageText", m0)
    check("поиск: один шаблон — сразу список пунктов с условиями", c and "f:documents:qf:1" in kb_data(c) and "f:documents:qr" in kb_data(c) and "—" in str(c["params"]["reply_markup"]), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:documents:qr", D)
    check("искать без условий нельзя", has("хотя бы для одного", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:documents:qf:2", D)
    c = has("выберите значение", "editMessageText", m0)
    check("пункт-список: кнопки значений", c and "f:documents:qv:0" in kb_data(c), c and text_of(c))
    m0 = mark(); gcb(OWNER, "f:documents:qv:0", D)
    c = has("Поиск: «Досье»", "editMessageText", m0)
    check("условие видно на кнопке пункта", c and "2. Группа: 1" in str(c["params"]["reply_markup"]), c and str(c["params"]["reply_markup"])[:300])
    m0 = mark(); gcb(OWNER, "f:documents:qf:1", D); has("что искать", "sendMessage", m0)
    m1 = mark(); gm(OWNER, "тестова")
    c = has("Поиск: «Досье»", "editMessageText", m1)
    check("второе условие (текст) добавлено", c and "1. Имя: тестова" in str(c["params"]["reply_markup"]), c and str(c["params"]["reply_markup"])[:300])
    m0 = mark(); gcb(OWNER, "f:documents:qr", D)
    c = has("найдено 2", "editMessageText", m0); t = c and text_of(c) or ""
    check("найдены Анна и Борис", c and "Анна" in t and "Борис" in t and "Иван" not in t, t)
    check("в результатах нет кнопок с глазиками", c and "👁" not in str(c["params"]["reply_markup"]))
    check("кнопки: открыть документ и показать пункт", c and "f:documents:qo:0" in kb_data(c) and "f:documents:qs:1" in kb_data(c), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:documents:qs:1", D)
    c = has("Имя:", "editMessageText", m0)
    check("значение пункта показано у всех найденных", c and "Анна Тестова" in text_of(c) and "Борис Тестова" in text_of(c), c and text_of(c))
    m0 = mark(); gcb(OWNER, "f:documents:qo:0", D)
    c = has("Анна", "editMessageText", m0)
    check("открыть найденный документ", c and "f:documents:fa" in kb_data(c), c and text_of(c))
    m0 = mark(); gcb(OWNER, "f:documents:q", D); has("Поиск: «Досье»", "editMessageText", m0)
    m0 = mark(); gcb(OWNER, "f:documents:qf:1", D); has("что искать", "sendMessage", m0)
    m1 = mark(); gm(OWNER, "борис")
    gcb(OWNER, "f:documents:qr", D)
    c = has("найдено 1", "editMessageText", m1)
    check("поиск по тексту: один результат", c and "Борис" in text_of(c), c and text_of(c))
    m0 = mark(); gcb(OWNER, "f:documents:qb", D); gcb(OWNER, "f:documents:qc:1", D); gcb(OWNER, "f:documents:qr", D)
    check("убрали условие — пустой поиск не запускается", has("хотя бы для одного", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:documents:x:r", D)
    c = has("корень", "editMessageText", m0)
    check("проводник: корень", c and "f:documents:x:t:0" in kb_data(c) and "f:documents:nd" in kb_data(c), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:documents:x:t:0", D)
    c = has("документов: 3", "editMessageText", m0)
    check("проводник: папка с кнопками", c and "f:documents:mv" in kb_data(c) and "f:documents:ndn" in kb_data(c), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:documents:mv", D); has("значения какого пункта", "editMessageText", m0)
    m0 = mark(); gcb(OWNER, "f:documents:mv1:1", D)
    c = has("Имя:", "editMessageText", m0)
    check("значения пункта по всей папке", c and "Борис" in text_of(c), c and text_of(c))

    print("== удаление, права")
    gcb(OWNER, "f:documents:x:r", D); gcb(OWNER, "f:documents:x:t:0", D); m0 = mark(); gcb(OWNER, "f:documents:x:d:0", D)
    has("Досье", "editMessageText", m0)
    m0 = mark(); gcb(BOB, "f:documents:dd", D)
    check("чужому нельзя удалять", has("Нет прав", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:documents:dd", D)
    c = has("Удалить документ", "editMessageText", m0)
    check("подтверждение удаления", c and "f:documents:ddy" in kb_data(c), c and text_of(c))
    gcb(OWNER, "f:documents:ddy", D); time.sleep(0.8)
    check("документ удалён", len(list((GDIR / "docs" / "Досье").glob("*.json"))) == 2)
    m0 = mark(); gcb(BOB, "f:documents:x:r", D)
    check("чтение доступно всем (docs_view)", has("корень", "editMessageText", m0) is not None)

    print("== данные: экспорт/импорт")
    m0 = mark(); gm(OWNER, "/data%s" % H)
    c = has("Данные группы", "sendMessage", m0); DM = last_mid(m0, "Данные группы")
    check("/data: панель", c and {"f:data:e", "f:data:i", "f:data:g"} <= set(kb_data(c)), c and kb_data(c))
    m0 = mark(); gm(BOB, "/data%s" % H)
    check("/data без прав", has("нет прав", "sendMessage", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:data:e", DM)
    check("экспорт: выбор раздела", has("Экспорт", "editMessageText", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:data:e:docs", DM)
    fs = dm_files(m0)
    check("экспорт docs пришёл в личку владельцу", len(fs) == 1 and file_bytes(fs[0])[:2] == b"\x1f\x8b", fs and fname(fs[0]))
    m0 = mark(); gcb(OWNER, "f:data:e:templates", DM)
    check("экспорт одного файла — json", any(fname(f).endswith(".tar.gz") or fname(f).endswith(".json") for f in dm_files(m0)))
    import io, tarfile
    m0 = mark(); gcb(OWNER, "f:data:e:all", DM); fs = dm_files(m0)
    tf = tarfile.open(fileobj=io.BytesIO(file_bytes(fs[0])), mode="r:gz") if fs else None
    names = tf.getnames() if tf else []
    check("архив всей даты содержит шаблон и документы", any("Досье.json" in n for n in names) and any("Борис" in n for n in names), names)
    ARC = file_bytes(fs[0]) if fs else b""
    # импорт: удалим документ и вернём из архива
    (GDIR / "docs" / "Досье" / "Иван.json").unlink()
    m0 = mark(); gcb(OWNER, "f:data:i:all", DM)
    check("импорт: просит файл", has("Пришлите файл", "editMessageText", m0) is not None)
    setbin("ARC1", ARC)
    m1 = mark(); gm(OWNER, None, document={"file_id": "ARC1", "file_name": "all.tar.gz", "file_size": len(ARC)})
    check("импорт из архива восстановил документ", has("Импортировано", "sendMessage", m1) is not None and (GDIR / "docs" / "Досье" / "Иван.json").exists())

    print("== git кнопками")
    m0 = mark(); gcb(OWNER, "f:data:g", DM)
    c = has("Git-синхронизация", "editMessageText", m0)
    check("git-экран", c and {"f:data:ga", "f:data:gon", "f:data:gn"} <= set(kb_data(c)), c and kb_data(c))
    m0 = mark(); gcb(OWNER, "f:data:gon", DM)
    check("включить без репозитория нельзя", has("Сначала подключите", "answerCallbackQuery", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:data:ga", DM)
    check("мастер репозитория сразу спрашивает ветку (без «публичный/приватный»)", has("В какую ветку", "editMessageText", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:data:gab:main", DM)
    check("мастер: просит ссылку", has("ссылка на репозиторий", "sendMessage", m0) is not None)
    m1 = mark(); gm(OWNER, REMOTE)
    c = has("пришлите токен", "editMessageText", m1)
    check("после ссылки — инструкция про токен и кнопка бота", c and "t.me/" in str(c["params"]["reply_markup"]), c and text_of(c))
    m0 = mark(); pm(OWNER, "tok_secret_123456")
    check("токен принят в личке", has("Токен принят", "sendMessage", m0) is not None)
    sec = tmp / "DATA" / "secrets" / ("%d.json" % GID)
    check("токен в secrets, не в json группы", sec.exists() and "tok_secret" in sec.read_text() and "tok_secret" not in (tmp / "data" / "groups" / ("%d.json" % GID)).read_text())
    m0 = mark(); gcb(OWNER, "f:data:gs", DM); has("Что синхронизировать", "editMessageText", m0)
    m0 = mark(); gcb(OWNER, "f:data:gc:birthdays", DM)
    c = has("Что синхронизировать", "editMessageText", m0)
    check("раздел отключён галочкой", c and "⬜ 🎂" in str(c["params"]["reply_markup"]), c and str(c["params"]["reply_markup"])[:300])
    gcb(OWNER, "f:data:gc:birthdays", DM)
    m0 = mark(); gcb(OWNER, "f:data:gon", DM)
    check("синхронизация включена", has("🟢 включена", "editMessageText", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:data:gn", DM)
    check("выгрузить сейчас", has("Git-синхронизация", "editMessageText", m0, 25) is not None)
    time.sleep(2)
    ls = subprocess.run(["git", "-C", str(tmp / "remote.git"), "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "main"], capture_output=True, text=True).stdout
    check("в репозитории лежат документы и шаблоны", "Досье.json" in ls and "Борис.json" in ls, ls)
    check("токена нет в репозитории", "tok_secret" not in subprocess.run(["git", "-C", str(tmp / "remote.git"), "grep", "-r", "tok_secret", "main"], capture_output=True, text=True).stdout)
    (GDIR / "docs" / "Досье" / "Борис.json").unlink()
    m0 = mark(); gcb(OWNER, "f:data:gr1:r1", DM)
    check("восстановление просит подтверждение", has("Восстановить из", "editMessageText", m0) is not None)
    m0 = mark(); gcb(OWNER, "f:data:gry:r1", DM); has("Git-синхронизация", "editMessageText", m0, 25)
    check("восстановлено из git", (GDIR / "docs" / "Досье" / "Борис.json").exists())
    m0 = mark(); gcb(OWNER, "f:data:gd1:r1", DM); gcb(OWNER, "f:data:gdy:r1", DM)
    check("репозиторий отвязан, токен удалён", has("отвязан", "answerCallbackQuery", m0) is not None and "tok_secret" not in sec.read_text() if sec.exists() else True)

    print("== выключение функции сохраняет данные")
    m0 = mark(); gcb(OWNER, "f:menu:t:documents", MENU); has("Функции группы", "editMessageText", m0)
    m0 = mark(); gcb(OWNER, "f:documents:m", D)
    check("кнопки выключенной функции не работают", has("отключена", "answerCallbackQuery", m0) is not None)
    check("файлы остались", (GDIR / "templates" / "Досье.json").exists())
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
