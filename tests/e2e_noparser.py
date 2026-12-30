#!/usr/bin/env python3
"""Бот с отключённым парсером артефактов: работает из копии проекта БЕЗ папки models и без зависимостей моделей."""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
import fake_tg

is_py = (ROOT / "run.py").exists()
fake, http_port, socks_port = fake_tg.start()
tmp = Path(tempfile.mkdtemp(prefix="toster-np-"))
proj = tmp / "proj"
shutil.copytree(ROOT, proj, ignore=shutil.ignore_patterns("models", "tests", "__pycache__", "data", ".git"), symlinks=True)
assert not (proj / "models").exists()
cfg = json.load(open(ROOT / "config.example.json", encoding="utf-8"))
cfg.update(token="T", proxy="socks5://127.0.0.1:%d" % socks_port, api_base="http://tg.test", artifact_parser_enabled=False,
           data_dir=str(tmp / "data"), models={}, artifact_types=[], model_python="/nonexistent/python", tesseract_cmd="/nonexistent/tesseract",
           scheduler_interval_sec=1)
(tmp / "config.json").write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
cmd = ["python3", str(proj / "run.py"), str(tmp / "config.json")] if is_py else ["node", str(proj / "src/index.js"), str(tmp / "config.json")]
logf = open(tmp / "bot.log", "w")
proc = subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT)
fails, total = [], 0
def check(n, c, d=""):
    global total; total += 1; print(("  ok   " if c else "  FAIL ") + n + ("" if c else " -> %s" % (d,)))
    if not c: fails.append(n)
def post(p, o): urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:%d%s" % (http_port, p), json.dumps(o).encode(), {"Content-Type": "application/json"})).read()
def calls(): return json.loads(urllib.request.urlopen("http://127.0.0.1:%d/_calls" % http_port).read())
def wait(pred, t=15, since=0):
    end = time.time() + t
    while time.time() < end:
        for c in calls()[since:]:
            if pred(c): return c
        time.sleep(0.15)
def txt(c): return str(c["params"].get("text") or c["params"].get("caption") or "")
mid = [100]
A = {"id": 1000, "first_name": "A", "username": "alice", "is_bot": False}
OWN = {"id": 555, "first_name": "O", "username": "own", "is_bot": False}
G = {"id": -1, "type": "supergroup", "title": "G"}
def pm(t): mid[0] += 1; post("/_inject", {"message": {"message_id": mid[0], "from": A, "chat": {"id": 1000, "type": "private"}, "text": t}})
def cb(d): mid[0] += 1; post("/_inject", {"callback_query": {"id": "c%d" % mid[0], "from": A, "data": d, "message": {"message_id": 5, "chat": {"id": 1000, "type": "private"}}}})
def gm(u, t): mid[0] += 1; post("/_inject", {"message": {"message_id": mid[0], "from": u, "chat": G, "text": t}})
try:
    assert wait(lambda c: c["method"] == "getUpdates", 20), (tmp / "bot.log").read_text()
    pm("/start"); c = wait(lambda c: "Выберите функцию" in txt(c)); m = json.dumps(c["params"]["reply_markup"], ensure_ascii=False)
    check("меню без «Счетчик артефактов», остальное есть", "Счетчик" not in m and "Помощь" in m and "Администрирование" in m and "Разработчик" in m, m)
    for d in ("m:counter", "c:new", "t:open:x", "a:harv"):
        s = len(calls()); cb(d)
        check("колбэк %s -> «раздел отключён»" % d, wait(lambda c: c["method"] == "answerCallbackQuery" and "отключён" in str(c["params"].get("text")), 5, s) is not None)
    cb("m:admin"); pm("Лера"); c = wait(lambda c: "Администрирование</b>" in txt(c)); m = json.dumps(c["params"]["reply_markup"], ensure_ascii=False)
    check("админка без харвеста, с группами", "Харвест" not in m and "Активные группы" in m, m)
    post("/_config", {"admins": {"-1": [{"status": "creator", "user": OWN}]}})
    gm(OWN, "/birthdays@hsu_toster_bot add @bob 15.03.1999"); s = len(calls())
    check("группа: дни рождения работают", wait(lambda c: "Добавлено" in txt(c)) is not None)
    gm(OWN, "/perms@hsu_toster_bot list"); check("группа: права работают", wait(lambda c: "Права" in txt(c)) is not None)
    time.sleep(0.5)
    log = (tmp / "bot.log").read_text(encoding="utf-8", errors="replace")
    check("в логе: раздел отключён, нет предупреждений про модели/tesseract/python", "отключён" in log and "Парсер артефактов" not in log, log[-600:])
    check("tmp-папка парсера не создаётся", not (tmp / "data" / "tmp").exists())
    check("копия проекта без models/ работает", not (proj / "models").exists())
finally:
    proc.terminate(); logf.close()
    print("ИТОГО: %d проверок, провалено %d" % (total, len(fails)))
    shutil.rmtree(tmp, ignore_errors=True)
    sys.exit(1 if fails else 0)
