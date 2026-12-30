#!/usr/bin/env python3
"""Подделка модели ap-v*: «скриншот» — JSON-список строк результата. CLI совместим с настоящими моделями."""
import argparse, csv, json, sys
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("folder"); ap.add_argument("--out", default="artifacts.csv"); ap.add_argument("--sep", default=";")
ap.add_argument("--debug", action="store_true"); ap.add_argument("--debug-dir", default="debug")
ap.add_argument("--templates", default=None); ap.add_argument("--harvest", action="store_true")
ap.add_argument("--tesseract-cmd", default=None)
a = ap.parse_args()
cols = ["Имя файла", "Тип", "Процент", "Уровень", "Улучшение", "Тон", "Модуль", "Статус"]
rows = []
for p in sorted(Path(a.folder).iterdir()):
    for r in json.loads(p.read_bytes().decode("utf-8")):
        r = dict(r); r.setdefault("Статус", "OK"); r["Имя файла"] = p.name
        rows.append({c: r.get(c, "") for c in cols})
    if a.debug:
        d = Path(a.debug_dir); d.mkdir(parents=True, exist_ok=True)
        from PIL import Image
        Image.new("RGB", (40, 20), "green").save(d / (p.stem + "_debug.png"))
        (d / (p.stem + "_debug.txt")).write_text("report", encoding="utf-8")
    if a.harvest:
        h = Path("templates/_harvest"); h.mkdir(parents=True, exist_ok=True)
        (h / (p.stem + "_1.png")).write_bytes(b"icon")
with open(a.out, "w", newline="", encoding="utf-8-sig") as f:
    w = csv.DictWriter(f, fieldnames=cols, delimiter=a.sep); w.writeheader(); w.writerows(rows)
print("done", len(rows), "templates=", a.templates, "harvest=", a.harvest, "debug=", a.debug)
