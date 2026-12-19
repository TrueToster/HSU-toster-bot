#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
artifact_parser.py — извлечение данных об артефактах из скриншотов мобильной игры.

Архитектура (anchor-based, без захардкоженных пикселей):

  1. Нормализация масштаба (ширина -> 1080 px). Дальше ВСЕ размеры считаются в долях
     радиуса кольца R найденного артефакта, поэтому алгоритм не зависит от масштаба.
  2. ЯКОРЬ = кольцо из 8 светящихся точек вокруг шестиугольника.
     Ищем яркие круглые блобы -> кластеризуем -> проверяем «кольцевость».
     Центр и радиус кольца (cx, cy, R) задают локальную систему координат.
  3. Вокруг якоря в относительных окнах (в долях R) ищем:
       • плашку % — зелёно-бирюзовая «таблетка» (цвет + пропорции),
       • квадратик уровня — светло-мятный квадрат (цвет + пропорции),
         либо текст «УР. X» слева в той же строке (OCR),
       • квантовое улучшение — чёрный/белый квадрат (контуры + форма).
  4. Тип — по оттенку (hue) свечения кольца. Иконка модуля — Template Matching
     по папке шаблонов (+ автосбор неизвестных иконок для расширения).
  5. Самопроверка: обрезанные по краю, без плашки %, с неполным кольцом и т.д.
     получают статус НЕПОЛНАЯ / ПРОВЕРИТЬ.
  6. Debug: копия скрина с рамками и подписями.

Запуск:
    python artifact_parser.py ./screens --debug
"""
import argparse
import csv
import json
import math
import os
import re
import sys
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

# ----------------------------------------------------------------------------
# КОНФИГУРАЦИЯ
# ----------------------------------------------------------------------------
NORM_WIDTH = 1080          # все скрины приводятся к этой ширине
ICON = 40                  # размер нормализованной иконки модуля
MATCH_THRESHOLD = 0.55     # минимальный score шаблона, ниже — «Неизвестно»
MAX_PCT_DIGITS = 3         # в процентах не бывает больше 3 цифр (защита от «%» -> «0/6/9»)

# Диапазоны оттенка (OpenCV hue 0..179) -> имя цвета
HUE_NAMES = [
    ("orange", 7, 25), ("yellow", 26, 38), ("green", 39, 80),
    ("cyan", 81, 105), ("blue", 106, 118), ("purple", 119, 149),
]  # всё, что >=150 или <=6 -> "pink"

# Цвет кольца -> тип артефакта.
# Подтверждено скринами: cyan=Щит, pink=Оружие, orange/золотой=Дрон.
# Остальное ЗАПОЛНИТЕ САМИ (или через --types types.json), пока будет "Неизвестно (цвет)".
COLOR_TO_TYPE = {
    "cyan": "Щит",
    "pink": "Оружие",
    "orange": "Дрон",
    "yellow": "Транспорт",
    "green": "Бой",
    "purple": "Добыча",
    "blue": "Shiiit",
}

# Окна поиска относительно центра кольца, в долях R: (dx_min, dx_max, dy_min, dy_max)
WIN_PILL = (-2.5, 2.5, -4.2, 2.4)      # плашка % (в сетке сверху, в списке снизу-справа)
WIN_LEVEL_BOX = (-2.4, 0.6, 1.0, 3.6)  # квадратик уровня (слева-снизу)
WIN_QUANTUM = (0.3, 3.0, -3.0, 0.8)    # квадрат улучшения (справа/сверху-справа)

COL = {  # цвета отладки (RGB)
    "anchor": (0, 255, 0), "pill": (255, 160, 0), "level": (255, 255, 0),
    "quantum": (255, 0, 255), "bad": (255, 40, 40), "text": (255, 255, 255),
}


# ----------------------------------------------------------------------------
# УТИЛИТЫ
# ----------------------------------------------------------------------------
def imread(path):
    """cv2.imread не читает юникодные пути (русские имена) — читаем через numpy."""
    data = np.fromfile(str(path), dtype=np.uint8)
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def normalize_scale(img):
    h, w = img.shape[:2]
    s = NORM_WIDTH / w
    if abs(s - 1) > 0.02:
        interp = cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC
        img = cv2.resize(img, (NORM_WIDTH, int(round(h * s))), interpolation=interp)
    return img


def normalize_brightness(hsv):
    """
    Список/сетка артефактов может рендериться заметно светлее или темнее в
    зависимости от игровых условий (затемнение экрана, разное освещение сцены) —
    фиксированный порог яркости для ЭТОГО не подходит. Приводим канал V к единому
    опорному уровню по 99-му перцентилю ЦВЕТНЫХ (насыщенных) пикселей — белый текст
    интерфейса (S≈0) в расчёт не берём, чтобы он не сбивал оценку.
    Если скрин и так нормально проэкспонирован (не слишком тёмный/светлый),
    коэффициент близок к 1 и канал оставляем как есть — чтобы не вносить лишний шум
    там, где и так всё работает.
    """
    H, S, V = cv2.split(hsv)
    colored = V[S >= 30]
    ref = float(np.percentile(colored, 99)) if colored.size > 500 else float(np.percentile(V, 99))
    ref = max(ref, 60.0)
    scale = max(0.5, min(4.0, 235.0 / ref))
    if 0.85 <= scale <= 1.2:
        return hsv, 1.0
    Vn = np.clip(V.astype(np.float32) * scale, 0, 255).astype(np.uint8)
    return cv2.merge([H, S, Vn]), scale


def hue_name(h):
    if h is None:
        return "white"
    if h >= 150 or h <= 6:
        return "pink"
    for name, lo, hi in HUE_NAMES:
        if lo <= h <= hi:
            return name
    return "orange" if h < 7 else "yellow"


def rel(a, box):
    """Центр box в координатах якоря, в долях R."""
    cx = (box[0] + box[2]) / 2.0
    cy = (box[1] + box[3]) / 2.0
    return (cx - a.cx) / a.R, (cy - a.cy) / a.R


def in_window(a, box, win):
    dx, dy = rel(a, box)
    return win[0] <= dx <= win[1] and win[2] <= dy <= win[3]


def greedy_assign(anchors, boxes, win):
    """Каждый бокс достаётся не более чем одному якорю (ближайшему)."""
    pairs = []
    for ai, a in enumerate(anchors):
        for bi, b in enumerate(boxes):
            if in_window(a, b, win):
                dx, dy = rel(a, b)
                pairs.append((math.hypot(dx, dy), ai, bi))
    pairs.sort()
    res, used = {}, set()
    for _, ai, bi in pairs:
        if ai in res or bi in used:
            continue
        res[ai] = boxes[bi]
        used.add(bi)
    return res


# ----------------------------------------------------------------------------
# OCR
# ----------------------------------------------------------------------------
class OCREngine:
    """
    tesseract (по умолчанию): быстрый, детерминированный, с whitelist цифр — для
    фиксированного алфавита «+0-9%» при нормальной предобработке точнее всего по соотношению
    «качество / вес / простота». easyocr — опциональный запасной вариант (--ocr easyocr).
    """

    def __init__(self, backend="tesseract", tess_cmd=None):
        self.backend = backend
        if backend == "tesseract":
            import pytesseract
            if tess_cmd or os.environ.get("TESSERACT_CMD"):
                pytesseract.pytesseract.tesseract_cmd = tess_cmd or os.environ["TESSERACT_CMD"]
            self.pt = pytesseract
        else:
            import easyocr
            self.reader = easyocr.Reader(["ru", "en"], gpu=False, verbose=False)

    def text(self, img, whitelist=None, psm=7, lang="eng"):
        try:
            if self.backend == "tesseract":
                cfg = f"--psm {psm}"
                if whitelist:
                    cfg += f" -c tessedit_char_whitelist={whitelist}"
                return self.pt.image_to_string(img, lang=lang, config=cfg).strip()
            out = self.reader.readtext(img, allowlist=whitelist, detail=0, paragraph=False)
            return " ".join(out).strip()
        except Exception as e:  # например, нет языка rus
            if lang != "eng":
                return self.text(img, whitelist, psm, "eng")
            print(f"  [OCR warning] {e}", file=sys.stderr)
            return ""


def prep_variants(crop_bgr, target_h=64):
    """Чёрный текст на белом фоне, апскейл, рамка. Возвращает несколько вариантов."""
    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
    s = target_h / max(1, gray.shape[0])
    gray = cv2.resize(gray, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
    variants = []
    clahe = cv2.createCLAHE(2.0, (4, 4)).apply(gray)
    for g in (gray, clahe):
        _, b = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        if b.mean() < 127:       # фон чёрный -> инвертируем
            b = 255 - b
        b = cv2.copyMakeBorder(b, 12, 12, 12, 12, cv2.BORDER_CONSTANT, value=255)
        variants.append(b)
    return variants


def inner(img, mx, my):
    h, w = img.shape[:2]
    return img[int(h * my):int(h * (1 - my)), int(w * mx):int(w * (1 - mx))]


def read_percent(ocr, crop):
    votes = []
    for b in prep_variants(inner(crop, 0.07, 0.16)):
        t = ocr.text(b, "+%0123456789", 7)
        head = t.split("%")[0]
        digits = re.sub(r"\D", "", head)
        if "%" not in t and len(digits) > MAX_PCT_DIGITS:
            digits = digits[:MAX_PCT_DIGITS]
        digits = digits[:MAX_PCT_DIGITS]
        if len(digits) >= 2:
            votes.append(digits)
    if not votes:
        return None
    return Counter(votes).most_common(1)[0][0]


def read_level_box(ocr, crop):
    votes = []
    for b in prep_variants(inner(crop, 0.14, 0.14), 80):
        for psm in (10, 7):
            digits = re.sub(r"\D", "", ocr.text(b, "0123456789", psm))
            if 1 <= len(digits) <= 2:
                votes.append(digits)
    return Counter(votes).most_common(1)[0][0] if votes else None


LEVEL_RE = re.compile(r"(?:УР|YP|VP|UP|ЧР)[\.\,:\s]*?(\d{1,2})", re.IGNORECASE)


def read_level_text(ocr, img, a):
    """Список: «УР. 7» левее артефакта, в той же строке (по вертикали ±1.2R)."""
    x1 = int(a.cx - 1.3 * a.R)
    y0, y1 = int(max(0, a.cy - 1.2 * a.R)), int(min(img.shape[0], a.cy + 1.2 * a.R))
    if x1 < 40 or y1 - y0 < 10:
        return None
    band = img[y0:y1, 0:x1]
    gray = cv2.cvtColor(band, cv2.COLOR_BGR2GRAY)
    gray = cv2.resize(gray, None, fx=2.5, fy=2.5, interpolation=cv2.INTER_CUBIC)
    _, b = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    if b.mean() < 127:
        b = 255 - b
    txt = ocr.text(b, None, 6, "rus+eng")
    m = LEVEL_RE.search(txt.replace("\n", " "))
    return m.group(1) if m else None


# ----------------------------------------------------------------------------
# ЯКОРЬ: кольцо из 8 точек
# ----------------------------------------------------------------------------
class Anchor:
    def __init__(self, cx, cy, R, dots):
        self.cx, self.cy, self.R, self.dots = cx, cy, R, dots
        xs = [d["box"][0] for d in dots] + [d["box"][2] for d in dots]
        ys = [d["box"][1] for d in dots] + [d["box"][3] for d in dots]
        self.box = (min(xs), min(ys), max(xs), max(ys))
        # результаты
        self.pill = self.level_box = self.level_text = self.quantum = None
        self.hue = None
        self.color = "white"
        self.atype = ""
        self.percent = self.level = self.module = self.tone = None
        self.module_score = 0.0
        self.has_quantum = False
        self.hard, self.soft = [], []
        self.synthetic = False   # True = получен методом _ring_blobs (цельный «бублик», не 8 точек)


def _dot_candidates(V, S, v_lo, v_hi, s_min, open_k):
    mask = (((V >= v_lo) & (S >= s_min)) | (V >= v_hi)).astype(np.uint8) * 255
    # точки полые (ободок + тёмная середина): заливаем отверстия, затем режем тонкие перемычки
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(mask)
    cv2.drawContours(filled, cnts, -1, 255, -1)
    filled = cv2.morphologyEx(filled, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (open_k, open_k)))
    n, _, stats, cent = cv2.connectedComponentsWithStats(filled, connectivity=8)
    cand = []
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if not (20 <= area <= 1500) or not (0.6 <= w / h <= 1.6) or area / (w * h) < 0.55:
            continue
        d = math.sqrt(4 * area / math.pi)
        cand.append({"x": float(cent[i][0]), "y": float(cent[i][1]), "d": d,
                     "box": (int(x), int(y), int(x + w), int(y + h))})
    return cand


def _ring_blobs(V, S, v_lo, v_hi, s_min):
    """
    Доп. способ найти якорь: на приглушённых скринах 8 точек свечения сливаются
    при пороге в один сплошной «бублик» ещё до того, как они видны как 8 раздельных
    пятен. Ищем контур с низким extent (area / bbox_area) и пустой серединой —
    это и есть кольцо целиком, даже если отдельные точки не разделяются.
    """
    mask = (((V >= v_lo) & (S >= s_min)) | (V >= v_hi)).astype(np.uint8) * 255
    cnts, hier = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    out = []
    if hier is None:
        return out
    for idx, c in enumerate(cnts):
        x, y, w, h = cv2.boundingRect(c)
        if w < 60 or h < 60 or not (0.75 <= w / h <= 1.33):
            continue
        area = cv2.contourArea(c)
        extent = area / (w * h)
        if not (0.22 <= extent <= 0.62):
            continue
        cx, cy, R = x + w / 2.0, y + h / 2.0, max(w, h) / 2.0
        cr = max(2, int(R * 0.25))
        center_patch = mask[int(cy - cr):int(cy + cr), int(cx - cr):int(cx + cr)]
        if center_patch.size == 0 or center_patch.mean() > 60:   # середина должна быть тёмной
            continue
        # среднее насыщение внутри кольца: отсеивает серые элементы интерфейса
        # (иконки/замки/квадраты), которые по форме похожи на тор, но не светятся
        ry0, ry1 = max(0, int(cy - R)), min(mask.shape[0], int(cy + R))
        rx0, rx1 = max(0, int(cx - R)), min(mask.shape[1], int(cx + R))
        sub_mask = mask[ry0:ry1, rx0:rx1]
        sub_s = S[ry0:ry1, rx0:rx1]
        ring_pixels = sub_s[sub_mask > 0]
        if ring_pixels.size < 20 or np.median(ring_pixels) < 25:
            continue
        fake_dots = [{"x": cx + R * math.cos(t), "y": cy + R * math.sin(t), "d": R * 0.22,
                      "box": (int(cx - 1), int(cy - 1), int(cx + 1), int(cy + 1))}
                     for t in np.linspace(0, 2 * math.pi, 8, endpoint=False)]
        a = Anchor(cx, cy, R, fake_dots)
        a.synthetic = True
        out.append(a)
    return out


def _group_into_rings(cand):
    parent = list(range(len(cand)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    # Точек в кольце может быть от 2 до 8, и они могут сильно различаться по размеру
    # (часть модулей даёт более крупную точку свечения) — поэтому не завязываемся на
    # фиксированное количество/соотношение размеров, а просто щедро связываем всё,
    # что лежит по соседству, а геометрическую проверку «это кольцо, а не мусор»
    # делаем ПОСЛЕ группировки (разброс радиусов от центра).
    for i in range(len(cand)):
        for j in range(i + 1, len(cand)):
            a, b = cand[i], cand[j]
            md = (a["d"] + b["d"]) / 2
            ratio = a["d"] / b["d"]
            if 0.25 <= ratio <= 4.0 and math.hypot(a["x"] - b["x"], a["y"] - b["y"]) < 2.3 * md:
                parent[find(i)] = find(j)
    groups = {}
    for i in range(len(cand)):
        groups.setdefault(find(i), []).append(cand[i])

    def _fit(g):
        pts = np.array([[d["x"], d["y"]] for d in g], np.float32)
        (cx, cy), R = cv2.minEnclosingCircle(pts)
        rad = np.hypot(pts[:, 0] - cx, pts[:, 1] - cy)
        return cx, cy, R, rad

    anchors = []
    for g in groups.values():
        # Один случайно примкнувший сосед (например, соседняя иконка на границе
        # допуска по расстоянию) может раздуть честную группу из 8 точек до 9-10 —
        # вместо того чтобы сразу выбрасывать такую группу целиком, пробуем убрать
        # самую «выбивающуюся» точку и проверить, не станет ли остаток кольцом.
        if len(g) > 8:
            while len(g) > 8:
                _, _, _, rad = _fit(g)
                worst = int(np.argmax(np.abs(rad - np.median(rad))))
                g = [d for k, d in enumerate(g) if k != worst]
        # Меньше 3 точек не позволяет надёжно отличить настоящее кольцо от двух
        # случайно оказавшихся рядом ярких пятен — такие группы отдаём только
        # запасному методу (_ring_blobs), который проверяет кольцевую форму целиком.
        if not (3 <= len(g) <= 8):
            continue
        cx, cy, R, rad = _fit(g)
        md = np.mean([d["d"] for d in g])
        # при малом числе точек (3-4) требуем более строгого совпадения с окружностью,
        # иначе «кольцом» случайно назовётся что угодно
        tol = 0.22 if len(g) >= 5 else 0.14
        if rad.mean() == 0 or rad.std() / rad.mean() > tol:
            continue                       # не кольцо
        if not (1.6 * md <= R <= 9.0 * md):
            continue
        anchors.append(Anchor(cx, cy, R, g))
    return anchors


def _dedup_anchors(anchors):
    # Настоящие якоря (8 отдельных точек с реальным цветом) всегда предпочтительнее
    # синтетических «бубликов» (ring_blobs) — у них честные данные по каждой точке.
    anchors.sort(key=lambda a: (a.synthetic, -len(a.dots)))
    kept = []
    for a in anchors:
        if all(math.hypot(a.cx - k.cx, a.cy - k.cy) > 0.6 * max(a.R, k.R) for k in kept):
            kept.append(a)
    return kept


def detect_anchors(hsv):
    """
    Кольцо из 8 точек ищем в несколько проходов с разной чувствительностью:
    скриншоты бывают контрастные (яркие неоновые кольца на тёмном фоне) и
    приглушённые (список грузов, полупрозрачные оверлеи) — единый фиксированный
    порог яркости не покрывает оба случая. Начинаем со строгого порога (меньше
    ложных слияний с соседними объектами) и, только если колец не нашлось,
    пробуем более мягкие пороги.
    """
    # hsv уже нормализован по яркости и чуть сглажен вызывающим кодом (process_image) —
    # так все последующие шаги (тип по цвету, плашка %, квадратик уровня) работают
    # с одним и тем же, согласованным по яркости изображением.
    H, S, V = cv2.split(hsv)
    # Лёгкое шумоподавление (сжатые/пересохранённые скрины, например, сделанные через
    # сторонние инструменты захвата на ПК, добавляют блочный шум, который дробит точки
    # кольца на несколько мелких осколков) — но применяем его НЕ к первому строгому
    # проходу, а только как отдельный дополнительный вариант маски: на чистых скринах
    # лишнее сглаживание наоборот портит мелкие точки (съедает их ниже порога площади),
    # поэтому пробуем оба варианта (исходный и сглаженный) и берём то, что сработало.
    V_smooth = cv2.medianBlur(V, 3)
    # Фиксированный перцентиль по всему кадру ненадёжен: скрин может содержать свою
    # яркую «неигровую» графику (иллюстрация корабля, белый текст), из-за которой
    # относительный порог уезжает. Поэтому вместо адаптации идём каскадом из
    # нескольких абсолютных порогов — от строгого (чёткие неоновые кольца на тёмном
    # фоне) до мягкого (приглушённые, полупрозрачные карточки в списке); второй и
    # третий проход включаются, только если предыдущие нашли мало/не нашли колец.
    passes = [
        (160.0, 215.0, 40, 13),   # строгий — контрастные скрины (сетка инвентаря)
        (120.0, 180.0, 30, 9),    # средний
        (90.0, 150.0, 22, 7),     # мягкий — приглушённые скрины (список грузов)
    ]
    anchors = []
    for v_lo, v_hi, s_min, open_k in passes:
        anchors.extend(_group_into_rings(_dot_candidates(V, S, v_lo, v_hi, s_min, open_k)))
    if not anchors:
        # Не нашли по исходной маске вообще ничего — пробуем сглаженную (помогает
        # на шумных/пересжатых скринах, где точки раздроблены компрессией).
        for v_lo, v_hi, s_min, open_k in passes:
            anchors.extend(_group_into_rings(_dot_candidates(V_smooth, S, v_lo, v_hi, s_min, open_k)))
    # Доп. способ («бублик» целиком) запускаем ВСЕГДА, а не только когда точечный
    # способ не нашёл ничего: на одном скрине одна карточка может нормально
    # разделиться на отдельные точки, а соседняя — слиться в сплошное кольцо
    # (чуть другая яркость/контраст того же элемента). _dedup_anchors ниже сам
    # отдаст предпочтение «настоящим» точечным анкерам там, где они есть, и
    # возьмёт синтетические только как заполнение пробелов.
    for v_lo, v_hi, s_min, open_k in passes:
        anchors.extend(_ring_blobs(V, S, v_lo, v_hi, s_min))
    anchors = _dedup_anchors(anchors)   # один и тот же артефакт мог найтись в нескольких проходах
    anchors.sort(key=lambda a: (round(a.cy / 60), a.cx))   # порядок «по строкам»
    return anchors


def ring_hue(hsv, a):
    for s_min in (45, 25, 15):
        hs = []
        for d in a.dots:
            x0, y0, x1, y1 = d["box"]
            p = int(max(2, d["d"] * 0.6))
            patch = hsv[max(0, y0 - p):y1 + p, max(0, x0 - p):x1 + p].reshape(-1, 3)
            sel = patch[(patch[:, 1] >= s_min) & (patch[:, 2] >= 110)]
            if len(sel):
                hs.append(sel[:, 0])
        if hs:
            h = np.concatenate(hs).astype(int)
            med = (int(np.median((h + 90) % 180)) - 90) % 180   # корректно для красного перехода
            return med
    return None


# ----------------------------------------------------------------------------
# ПЛАШКА %, КВАДРАТИК УРОВНЯ
# ----------------------------------------------------------------------------
def color_boxes(mask, Rm, w_rng, h_rng, ar_rng, min_extent, k_frac=0.15):
    k = 3   # маленькое ядро: большое склеивает плашку с соседними объектами
    m = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((k, k), np.uint8))
    cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    out = []
    for c in cnts:
        x, y, w, h = cv2.boundingRect(c)
        if not (w_rng[0] * Rm <= w <= w_rng[1] * Rm and h_rng[0] * Rm <= h <= h_rng[1] * Rm):
            continue
        if not (ar_rng[0] <= w / h <= ar_rng[1]):
            continue
        if cv2.contourArea(c) / (w * h) < min_extent:
            continue
        out.append((x, y, x + w, y + h))
    return out


def detect_pills(hsv, anchors, Rm):
    H, S, V = cv2.split(hsv)
    m = ((H >= 70) & (H <= 100) & (S >= 100) & (V >= 60)).astype(np.uint8) * 255
    for a in anchors:                      # вычёркиваем точки колец (cyan-кольцо тоже в диапазоне)
        for d in a.dots:
            cv2.circle(m, (int(d["x"]), int(d["y"])), int(d["d"] * 1.3), 0, -1)
    return color_boxes(m, Rm, (1.4, 4.2), (0.5, 1.6), (1.8, 5.5), 0.6)


def detect_level_boxes(hsv, anchors, Rm):
    H, S, V = cv2.split(hsv)
    m = ((H >= 70) & (H <= 100) & (S >= 20) & (S <= 150) & (V >= 175)).astype(np.uint8) * 255
    for a in anchors:
        for d in a.dots:
            cv2.circle(m, (int(d["x"]), int(d["y"])), int(d["d"] * 1.3), 0, -1)
    return color_boxes(m, Rm, (0.4, 1.25), (0.4, 1.25), (0.7, 1.45), 0.6, 0.12)


# ----------------------------------------------------------------------------
# КВАНТОВОЕ УЛУЧШЕНИЕ: чёрный/белый квадрат
# ----------------------------------------------------------------------------
def find_quantum(gray, sat, a):
    """Ищет тёмный/светлый квадрат в окне справа-сверху от кольца.
    Источники контуров: маска тёмного, маска светлого, контуры Canny (для бледных на тёмном фоне)."""
    H, W = gray.shape
    R = a.R
    x0, x1 = int(max(0, a.cx + WIN_QUANTUM[0] * R)), int(min(W, a.cx + WIN_QUANTUM[1] * R))
    y0, y1 = int(max(0, a.cy + WIN_QUANTUM[2] * R)), int(min(H, a.cy + WIN_QUANTUM[3] * R))
    if x1 - x0 < R * 0.6 or y1 - y0 < R * 0.6:
        return None
    roi = cv2.GaussianBlur(gray[y0:y1, x0:x1], (3, 3), 0)
    sat_roi = sat[y0:y1, x0:x1]
    bg = float(np.median(roi))
    k = max(3, int(R * 0.1)) | 1
    kern = np.ones((k, k), np.uint8)
    dark = (roi < min(0.45 * bg, 60)).astype(np.uint8) * 255
    light = ((roi > bg + 60) & (sat_roi < 70)).astype(np.uint8) * 255
    srcs = [cv2.morphologyEx(dark, cv2.MORPH_CLOSE, kern),
            cv2.morphologyEx(light, cv2.MORPH_CLOSE, kern)]
    edges0 = cv2.Canny(roi, 20, 60)
    for kf in (0.08, 0.14):
        kk = max(3, int(R * kf)) | 1
        srcs.append(cv2.morphologyEx(edges0, cv2.MORPH_CLOSE, np.ones((kk, kk), np.uint8)))

    best = None
    for src in srcs:
        cnts, _ = cv2.findContours(src, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in cnts:
            x, y, w, h = cv2.boundingRect(c)
            if not (0.5 * R <= w <= 1.7 * R and 0.5 * R <= h <= 1.7 * R):
                continue
            if not (0.78 <= w / h <= 1.28):
                continue
            extent = cv2.contourArea(c) / (w * h)
            if extent < 0.65:
                continue
            bx = (x0 + x, y0 + y, x0 + x + w, y0 + y + h)
            cxb, cyb = (bx[0] + bx[2]) / 2, (bx[1] + bx[3]) / 2
            if math.hypot(cxb - a.cx, cyb - a.cy) < 1.25 * R:      # не внутри диска артефакта
                continue
            if a.pill:                                             # не плашка %
                ix = max(0, min(bx[2], a.pill[2]) - max(bx[0], a.pill[0]))
                iy = max(0, min(bx[3], a.pill[3]) - max(bx[1], a.pill[1]))
                if ix * iy > 0.2 * w * h:
                    continue
            m = int(0.22 * w)
            inn = gray[bx[1] + m:bx[3] - m, bx[0] + m:bx[2] - m]
            pad = max(3, int(0.15 * w))
            ox0, oy0 = max(0, bx[0] - pad), max(0, bx[1] - pad)
            ox1, oy1 = min(W, bx[2] + pad), min(H, bx[3] + pad)
            ring = gray[oy0:oy1, ox0:ox1].astype(np.float32).copy()
            ring[(bx[1] - oy0):(bx[3] - oy0), (bx[0] - ox0):(bx[2] - ox0)] = np.nan
            if inn.size == 0 or np.all(np.isnan(ring)):
                continue
            inn_med, out_med = float(np.median(inn)), float(np.nanmedian(ring))
            if abs(inn_med - out_med) < 15:
                continue
            score = extent * (1 - abs(1 - w / h)) * (1 + 0.001 * w * h)
            if best is None or score > best["score"]:
                best = {"box": bx, "score": score,
                        "tone": "Светлое" if inn_med > 100 else "Темное"}
    return best


# ----------------------------------------------------------------------------
# ИКОНКИ МОДУЛЕЙ: template matching
# ----------------------------------------------------------------------------
def norm_icon(gray):
    g = cv2.resize(gray, (ICON, ICON), interpolation=cv2.INTER_AREA)
    border = np.concatenate([g[0, :], g[-1, :], g[:, 0], g[:, -1]])
    if np.median(border) > 127:     # светлый квадрат -> приводим к «светлая иконка на тёмном»
        g = 255 - g
    return cv2.normalize(g, None, 0, 255, cv2.NORM_MINMAX)


def load_templates(folder):
    tpls = []
    folder = Path(folder)
    if not folder.is_dir():
        return tpls
    for p in sorted(folder.glob("*.*")):
        if p.suffix.lower() not in (".png", ".jpg", ".jpeg", ".bmp"):
            continue
        img = cv2.imdecode(np.fromfile(str(p), np.uint8), cv2.IMREAD_GRAYSCALE)
        if img is None:
            continue
        name = re.sub(r"[_\-]\d+$", "", p.stem)      # shield_1.png, shield_2.png -> "shield"
        tpls.append((name, norm_icon(img)))
    return tpls


def match_icon(gray_crop, tpls):
    if not tpls:
        return None, 0.0
    q = norm_icon(gray_crop)
    best_name, best = None, -1.0
    for name, t in tpls:
        for s in (0.75, 0.85, 1.0):
            sz = int(ICON * s)
            tt = cv2.resize(t, (sz, sz), interpolation=cv2.INTER_AREA)
            sc = float(cv2.matchTemplate(q, tt, cv2.TM_CCOEFF_NORMED).max())
            if sc > best:
                best_name, best = name, sc
    return best_name, best


# ----------------------------------------------------------------------------
# ОБРАБОТКА ОДНОГО СКРИНА
# ----------------------------------------------------------------------------
def process_image(path, ocr, tpls, args, harvest_dir):
    raw = imread(path)
    if raw is None:
        print(f"  не удалось прочитать {path.name}", file=sys.stderr)
        return [], None
    img = normalize_scale(raw)
    H, W = img.shape[:2]
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    # Нормализуем яркость ОДИН раз и используем этот hsv для всего дальнейшего —
    # детекции якоря, определения типа по цвету, поиска плашки/квадратика уровня —
    # чтобы все шаги были согласованы между собой.
    hsv, bscale = normalize_brightness(hsv)
    if bscale != 1.0:
        print(f"  [яркость] скрин скорректирован ×{bscale:.2f} перед анализом")

    anchors = detect_anchors(hsv)
    if not anchors:
        return [], img
    Rm = float(np.median([a.R for a in anchors]))

    pills = greedy_assign(anchors, detect_pills(hsv, anchors, Rm), WIN_PILL)
    lboxes = greedy_assign(anchors, detect_level_boxes(hsv, anchors, Rm), WIN_LEVEL_BOX)

    for i, a in enumerate(anchors):
        # --- тип по цвету кольца
        a.hue = ring_hue(hsv, a)
        a.color = hue_name(a.hue)
        a.atype = COLOR_TO_TYPE.get(a.color, f"Неизвестно ({a.color})")
        if a.atype.startswith("Неизвестно"):
            a.soft.append("тип не сопоставлен с цветом")

        # --- самопроверка геометрии
        x0, y0, x1, y1 = a.box
        m = 3
        if x0 <= m or y0 <= m or x1 >= W - m or y1 >= H - m:
            a.hard.append("кольцо у края кадра (обрезан)")
        if a.synthetic:
            # нашли как сплошной «бублик», а не по отдельным точкам — менее надёжно,
            # стоит перепроверить глазами по debug-картинке
            a.soft.append("якорь определён по форме кольца целиком (точки не разделились)")

        # --- плашка %
        a.pill = pills.get(i)
        if a.pill is None:
            a.hard.append("плашка % не найдена (обрезана/закрыта)")
        else:
            crop = img[a.pill[1]:a.pill[3], a.pill[0]:a.pill[2]]
            a.percent = read_percent(ocr, crop)
            if a.percent is None:
                a.soft.append("процент не распознан")
            elif not (50 <= int(a.percent) <= 999):
                a.soft.append(f"подозрительный процент {a.percent}")

        # --- уровень: квадратик -> иначе текст «УР. X»
        a.level_box = lboxes.get(i)
        lvl_box = lvl_txt = None
        if a.level_box:
            crop = img[a.level_box[1]:a.level_box[3], a.level_box[0]:a.level_box[2]]
            lvl_box = read_level_box(ocr, crop)
        if lvl_box is None:
            lvl_txt = read_level_text(ocr, img, a)
        a.level = lvl_box or lvl_txt
        if lvl_box and lvl_txt and lvl_box != lvl_txt:
            a.soft.append(f"уровень: квадрат={lvl_box}, текст={lvl_txt}")
        if a.level is None:
            a.soft.append("уровень не найден")

        # --- квантовое улучшение
        q = find_quantum(gray, hsv[:, :, 1], a)
        if q:
            a.has_quantum = True
            a.quantum = q["box"]
            a.tone = q["tone"]
            bx = q["box"]
            mx = int(0.12 * (bx[2] - bx[0]))
            icon = gray[bx[1] + mx:bx[3] - mx, bx[0] + mx:bx[2] - mx]
            if icon.size:
                name, sc = match_icon(icon, tpls)
                a.module_score = sc
                if name and sc >= MATCH_THRESHOLD:
                    a.module = name
                else:
                    a.module = "Неизвестно"
                    a.soft.append("иконка модуля не распознана")
                    if harvest_dir is not None or args.harvest:
                        d = Path(harvest_dir or "templates/_harvest")
                        d.mkdir(parents=True, exist_ok=True)
                        out = d / f"{path.stem}_{i + 1}.png"
                        up = cv2.resize(icon, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)
                        cv2.imencode(".png", up)[1].tofile(str(out))
        print(f"  #{i + 1}: цвет={a.color}(h={a.hue}) тип={a.atype} %={a.percent} "
              f"ур={a.level} улучш={'да' if a.has_quantum else 'нет'} "
              f"тон={a.tone} модуль={a.module}({a.module_score:.2f})"
              + (f"  [!] {'; '.join(a.hard + a.soft)}" if a.hard or a.soft else ""))

    rows = []
    for a in anchors:
        if a.hard:
            status = "НЕПОЛНАЯ: " + "; ".join(a.hard + a.soft)
        elif a.soft:
            status = "ПРОВЕРИТЬ: " + "; ".join(a.soft)
        else:
            status = "OK"
        if a.hard and args.skip_incomplete:
            continue
        rows.append({
            "Имя файла": path.name,
            "Тип": a.atype,
            "Процент": f"+{a.percent}%" if a.percent else "",
            "Уровень": a.level or "",
            "Улучшение": "Есть" if a.has_quantum else "Нет",
            "Тон": a.tone or "",
            "Модуль": a.module or "",
            "Статус": status,
        })
    dbg = draw_debug(img, anchors) if args.debug else None
    return rows, dbg


# ----------------------------------------------------------------------------
# DEBUG-ОТРИСОВКА (PIL — чтобы рисовать кириллицу)
# ----------------------------------------------------------------------------
def get_font(size):
    for p in ("arial.ttf", "DejaVuSans.ttf", "C:/Windows/Fonts/arial.ttf",
              "/Library/Fonts/Arial.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf",
              "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(p, size)
        except OSError:
            continue
    return ImageFont.load_default()


def draw_debug(img, anchors):
    pil = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    dr = ImageDraw.Draw(pil)
    font = get_font(16)

    def label(xy, text, color):
        x, y = xy
        bb = dr.textbbox((x, y), text, font=font)
        dr.rectangle(bb, fill=(0, 0, 0))
        dr.text((x, y), text, fill=color, font=font)

    for i, a in enumerate(anchors):
        col = COL["bad"] if a.hard else COL["anchor"]
        x0, y0, x1, y1 = [int(v) for v in a.box]
        pad = int(a.R * 0.25)
        dr.rectangle((x0 - pad, y0 - pad, x1 + pad, y1 + pad), outline=col, width=3)
        label((x0 - pad, y1 + pad + 2), f"#{i + 1} {a.atype}", col)
        if a.pill:
            dr.rectangle(a.pill, outline=COL["pill"], width=2)
            label((a.pill[0], a.pill[1] - 20), f"%={a.percent}", COL["pill"])
        if a.level_box:
            dr.rectangle(a.level_box, outline=COL["level"], width=2)
        if a.level:
            xy = (a.level_box[0], a.level_box[3] + 2) if a.level_box else (int(a.cx - 3 * a.R), int(a.cy))
            label(xy, f"УР.{a.level}", COL["level"])
        if a.quantum:
            dr.rectangle(a.quantum, outline=COL["quantum"], width=2)
            label((a.quantum[0], a.quantum[1] - 20), f"{a.tone}/{a.module}", COL["quantum"])
        if a.hard:
            label((x0 - pad, y0 - pad - 20), "НЕПОЛНАЯ", COL["bad"])
    return cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)


# ----------------------------------------------------------------------------
# MAIN
# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="Парсер артефактов из скриншотов")
    ap.add_argument("folder", help="папка со скриншотами")
    ap.add_argument("--out", default="artifacts.csv")
    ap.add_argument("--sep", default=";", help="разделитель CSV (';' для русского Excel)")
    ap.add_argument("--debug", action="store_true", help="сохранять картинки с рамками")
    ap.add_argument("--debug-dir", default="debug")
    ap.add_argument("--templates", default="templates/modules", help="папка шаблонов иконок")
    ap.add_argument("--harvest", action="store_true",
                    help="сохранять вырезки неопознанных иконок в templates/_harvest")
    ap.add_argument("--ocr", choices=["tesseract", "easyocr"], default="tesseract")
    ap.add_argument("--tesseract-cmd", default=None, help="путь к tesseract.exe")
    ap.add_argument("--skip-incomplete", action="store_true",
                    help="не писать в CSV обрезанные/неполные артефакты")
    ap.add_argument("--types", default=None,
                    help='JSON {"purple": "Двигатель", ...} — сопоставление цвет->тип')
    args = ap.parse_args()

    if args.types:
        COLOR_TO_TYPE.update(json.loads(Path(args.types).read_text(encoding="utf-8")))

    folder = Path(args.folder)
    files = sorted(p for p in folder.iterdir()
                   if p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp", ".bmp"))
    if not files:
        sys.exit("В папке нет изображений")

    ocr = OCREngine(args.ocr, args.tesseract_cmd)
    tpls = load_templates(args.templates)
    print(f"Шаблонов иконок: {len(tpls)}  (папка {args.templates})")
    if args.debug:
        Path(args.debug_dir).mkdir(parents=True, exist_ok=True)

    all_rows = []
    for p in files:
        print(f"\n{p.name}")
        rows, dbg = process_image(p, ocr, tpls, args, None)
        if not rows:
            print("  артефакты не найдены")
        all_rows += rows
        if dbg is not None:
            out = Path(args.debug_dir) / f"{p.stem}_debug.png"
            cv2.imencode(".png", dbg)[1].tofile(str(out))

    cols = ["Имя файла", "Тип", "Процент", "Уровень", "Улучшение", "Тон", "Модуль", "Статус"]
    with open(args.out, "w", newline="", encoding="utf-8-sig") as f:   # utf-8-sig — Excel видит кириллицу
        w = csv.DictWriter(f, fieldnames=cols, delimiter=args.sep)
        w.writeheader()
        w.writerows(all_rows)
    bad = sum(1 for r in all_rows if r["Статус"] != "OK")
    print(f"\nГотово: {len(all_rows)} артефактов -> {args.out}  (требуют внимания: {bad})")


if __name__ == "__main__":
    main()