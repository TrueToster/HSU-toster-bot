#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Artifact screenshot parser v2. Anchor = dark central core + colored radial halo.
Does NOT assume a fixed number/size of orbiting dots. Supports inventory grid and cargo list.
"""
import argparse, csv, math, re, sys
from pathlib import Path
import cv2
import numpy as np

COLORS = {
    'cyan': (80, 100), 'blue': (100, 125), 'purple': (125, 155),
    'pink': (0, 10), 'red': (0, 10), 'yellow': (20, 38), 'orange': (8, 22), 'green': (38, 85)
}
COLOR_TYPES = {'cyan':'Щит','blue':'Щит','purple':'Добыча','pink':'Оружие','red':'Оружие','yellow':'Транспорт','orange':'Дрон','green':'Бой'}


def imread(path):
    b=np.fromfile(str(path),np.uint8); return cv2.imdecode(b,cv2.IMREAD_COLOR)
def imwrite(path,img):
    Path(path).parent.mkdir(parents=True,exist_ok=True)
    ext=Path(path).suffix or '.png'
    ok,encoded=cv2.imencode(ext,img)
    if not ok: raise RuntimeError(f'Failed to encode debug image: {path}')
    encoded.tofile(str(path))
    return True
def resize_for_detection(img, maxw=900):
    h,w=img.shape[:2]
    s=min(1.0,maxw/w)
    return cv2.resize(img,(round(w*s),round(h*s)),interpolation=cv2.INTER_AREA) if s<1 else img

def artifact_score(hsv, gray, cx, cy, r):
    H,W=gray.shape
    x0=max(0,int(cx-1.7*r));x1=min(W,int(cx+1.7*r));y0=max(0,int(cy-1.7*r));y1=min(H,int(cy+1.7*r))
    if x1<=x0 or y1<=y0:return 0,None
    yy,xx=np.mgrid[y0:y1,x0:x1];d=np.sqrt((xx-cx)**2+(yy-cy)**2)
    core=d<.62*r; ann=(d>.65*r)&(d<1.5*r)
    g=gray[y0:y1,x0:x1];hp=hsv[y0:y1,x0:x1]
    if core.sum()<10 or ann.sum()<30:return 0,None
    core_v=float(np.mean(g[core])); ann_v=float(np.mean(g[ann]))
    color=((hp[:,:,1]>30)&(hp[:,:,2]>65))[ann]
    frac=float(np.mean(color)); contrast=max(0,ann_v-core_v)
    score=frac+.25*min(contrast,100)/100
    return score,(core_v,ann_v,frac)

def detect_anchors(img, debug=False):
    """Detect dark central cores with a size-adaptive Hough configuration.

    Full-size game screenshots use the original radius range that is reliable
    for the 600px-wide captures. Small/compressed screenshots use a separate
    low-radius pass: the old minRadius>=14 setting was too large and missed
    every artifact in those images. NMS is performed after scoring.
    """
    hsv=cv2.cvtColor(img,cv2.COLOR_BGR2HSV)
    gray=cv2.cvtColor(img,cv2.COLOR_BGR2GRAY)
    H,W=gray.shape
    blur=cv2.GaussianBlur(gray,(5,5),1.3 if W>=450 else 1.25)
    if W < 450:
        # Tiny screenshots: core radius is often 6-12 px.
        min_r=max(4,int(round(W*.014)))
        max_r=max(min_r+5,int(round(W*.046)))
        min_dist=9
        param2=16
        thresholds=(72,62,.24,.55)
        nms_floor=20.0
    else:
        # Standard screenshots: preserve the empirically validated settings.
        min_r=max(14,int(round(W*.023)))
        max_r=max(25,int(round(W*.042)))
        min_dist=18
        param2=18
        thresholds=(65,65,.10,.30)
        nms_floor=22.0
    circles=cv2.HoughCircles(blur,cv2.HOUGH_GRADIENT,dp=1.2,
        minDist=min_dist,param1=100,param2=param2,
        minRadius=min_r,maxRadius=max_r)
    if circles is None:return []
    core_limit,ann_limit,frac_limit,score_limit=thresholds
    candidates=[]
    for cx,cy,r in circles[0]:
        sc,stats=artifact_score(hsv,gray,cx,cy,r)
        if stats is None:continue
        core_v,ann_v,frac=stats
        if core_v<core_limit and ann_v>ann_limit and frac>frac_limit and sc>score_limit:
            candidates.append({'cx':float(cx),'cy':float(cy),'R':float(r),
                              'score':float(sc),'stats':stats})
    candidates.sort(key=lambda a:a['score'],reverse=True)
    kept=[]
    for c in candidates:
        suppress=max(nms_floor,1.85*c['R'] if W < 450 else 1.55*c['R'])
        if any(math.hypot(c['cx']-k['cx'],c['cy']-k['cy'])<suppress for k in kept):
            continue
        kept.append(c)
    # Row-major order with radius-adaptive row tolerance.
    kept.sort(key=lambda a:a['cy'])
    rows=[]
    for c in kept:
        tol=max(13.0,1.5*c['R'])
        if not rows or abs(c['cy']-rows[-1]['mean_y'])>tol:
            rows.append({'items':[c],'mean_y':c['cy']})
        else:
            rows[-1]['items'].append(c)
            rows[-1]['mean_y']=float(np.mean([z['cy'] for z in rows[-1]['items']]))
    ordered=[]
    for row in rows:
        ordered.extend(sorted(row['items'],key=lambda a:a['cx']))
    return ordered

def ring_color(hsv,a):
    cx,cy,R=a['cx'],a['cy'],a['R']; H,W=hsv.shape[:2]
    yy,xx=np.ogrid[:H,:W]; d=np.sqrt((xx-cx)**2+(yy-cy)**2)
    m=(d>R*.55)&(d<R*1.35)&(hsv[:,:,1]>45)&(hsv[:,:,2]>65)
    hs=hsv[:,:,0][m]
    if len(hs)<5:return 'unknown',None
    med=int(np.median(hs))
    if med<=9 or med>=156:return 'pink',med
    if 10<=med<=24:return 'orange',med
    if 25<=med<=37:return 'yellow',med
    if 38<=med<=84:return 'green',med
    if 85<=med<=105:return 'cyan',med
    if 106<=med<=124:return 'blue',med
    return 'purple',med

def bounds(a, pad=1.45):
    R=a['R']; cx=a['cx'];cy=a['cy'];return (int(cx-pad*R),int(cy-pad*R),int(cx+pad*R),int(cy+pad*R))
def ocr_digits(crop, whitelist, psm_modes=(8,13,10,7), scale=5):
    """Run OCR on several high-contrast variants and return the most plausible digit string."""
    if crop is None or crop.size == 0:
        return None
    import pytesseract
    gray=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY) if crop.ndim==3 else crop.copy()
    gray=cv2.resize(gray,None,fx=scale,fy=scale,interpolation=cv2.INTER_CUBIC)
    variants=[gray]
    # threshold variants: UI text is pale on dark green; inverted also helps Tesseract
    for mode in (cv2.THRESH_BINARY, cv2.THRESH_BINARY+cv2.THRESH_OTSU, cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU):
        if mode==cv2.THRESH_BINARY:
            variants.append(cv2.threshold(gray,150,255,mode)[1])
        else:
            variants.append(cv2.threshold(gray,0,255,mode)[1])
    results=[]
    for v in variants:
        for psm in psm_modes:
            try:
                data=pytesseract.image_to_data(v,config=f'--psm {psm} -c tessedit_char_whitelist={whitelist}',output_type=pytesseract.Output.DICT)
                text=''.join(t.strip() for t in data['text'] if t.strip())
                confs=[float(c) for c,t in zip(data['conf'],data['text']) if t.strip() and float(c)>=0]
                conf=float(np.mean(confs)) if confs else 0.0
                results.append((conf,text))
            except Exception:
                continue
    # Prefer valid-shaped values, then OCR confidence.
    return max(results,key=lambda z:(bool(re.search(r'\d',z[1])),z[0]))[1] if results else None

def _ocr_percent_crop(crop):
    """Fast OCR for a tight percentage badge, with a small set of robust variants."""
    if crop is None or crop.size == 0:return None
    import pytesseract
    from collections import Counter
    h,w=crop.shape[:2]
    ix0=max(1,round(.08*w));ix1=max(ix0+1,w-round(.06*w))
    iy0=max(1,round(.10*h));iy1=max(iy0+1,h-round(.10*h))
    inner=crop[iy0:iy1,ix0:ix1]
    gray=cv2.cvtColor(inner,cv2.COLOR_BGR2GRAY)
    hsv=cv2.cvtColor(inner,cv2.COLOR_BGR2HSV)
    scale=6;g=cv2.resize(gray,None,fx=scale,fy=scale,interpolation=cv2.INTER_CUBIC)
    variants=[g,cv2.threshold(g,0,255,cv2.THRESH_BINARY+cv2.THRESH_OTSU)[1]]
    mint=cv2.inRange(hsv,np.array([68,18,145]),np.array([112,180,255]))
    variants.append(cv2.resize(mint,None,fx=scale,fy=scale,interpolation=cv2.INTER_CUBIC))
    votes=[]
    def extract(txt):
        vals=[]
        for d in re.findall(r'\d+',txt):
            if len(d)>=3:
                for candidate in (d[-3:],d[:3]):
                    if 100<=int(candidate)<=300:vals.append(candidate)
            elif len(d)==2 and 10<=int(d)<=99:
                candidate='1'+d
                if 100<=int(candidate)<=300:vals.append(candidate)
        return vals
    # First two grayscale OCR passes are usually sufficient; return on agreement.
    for v in variants:
        for psm in (7,10):
            try:txt=pytesseract.image_to_string(v,config=f'--psm {psm} -c tessedit_char_whitelist=0123456789%+').strip()
            except Exception:continue
            votes.extend(extract(txt))
        counts=Counter(votes)
        if counts:
            value,count=counts.most_common(1)[0]
            if count>=2:return value
    if not votes:return None
    counts=Counter(votes);value,count=counts.most_common(1)[0]
    return value if count/len(votes)>=.40 else None


def find_percent(img,a):
    """Find a percentage pill by relative position; grid and cargo have distinct zones.
    Candidate pills are anchored to their own artifact so adjacent rows cannot reuse
    another row's percentage. If debug rectangles merge the contour, OCR a small
    expected-location crop as fallback.
    """
    hsv=cv2.cvtColor(img,cv2.COLOR_BGR2HSV);H,W=hsv.shape[:2]
    mask=((hsv[:,:,0]>=68)&(hsv[:,:,0]<=108)&(hsv[:,:,1]>28)&(hsv[:,:,2]>125)).astype(np.uint8)*255
    cnts,_=cv2.findContours(mask,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    cx,cy,R=a['cx'],a['cy'],a['R']; candidates=[]
    for c in cnts:
        x,y,w,h=cv2.boundingRect(c)
        if not(2.45*R<=w<=5.3*R and .65*R<=h<=2.65*R and w/h>=1.35):continue
        dx=(x+w/2-cx)/R;dy=(y+h/2-cy)/R
        # Grid badge is above the artifact; cargo badge is lower-right.
        if W<450:
            # These narrow screenshots are cargo/list layout; never borrow a
            # pill from the previous row (which appears above the next anchor).
            if not (.55<=dx<=2.65 and 1.0<=dy<=3.45):continue
            d=math.hypot(dx-1.45,dy-(2.15 if R<12.5 else 1.55));layout='cargo'
        elif -1.2<=dx<=1.9 and -5.6<=dy<=-2.7:
            d=math.hypot(dx-.25,dy+4.15); layout='grid'
        elif .55<=dx<=2.65 and .75<=dy<=2.8:
            d=math.hypot(dx-1.45,dy-1.55); layout='cargo'
        else:continue
        candidates.append((d,(x,y,x+w,y+h),layout))
    candidates.sort(key=lambda z:z[0])
    for _,box,layout in candidates[:5]:
        x0,y0,x1,y1=box
        # Crop strictly to badge, minimal padding. Extra padding was previously
        # letting adjacent orbit dots/debug labels contaminate the OCR.
        pad_x=max(1,round(.04*R));pad_y=max(1,round(.04*R))
        x0=max(0,x0-pad_x);y0=max(0,y0-pad_y);x1=min(W,x1+pad_x);y1=min(H,y1+pad_y)
        value=_ocr_percent_crop(img[y0:y1,x0:x1])
        if value:return value,(x0,y0,x1,y1)
    # Geometry fallback for pill contours obscured by parser annotation boxes.
    # Use the same layout-specific positions and never allow a crop to cross
    # into the next row by keeping it centered on this artifact.
    expected=([(1.45,2.5,4.5,2.15)] if W<450 and R<12.5 else ([(1.45,1.55,4.0,1.65)] if W>=450 or R>=12.5 else [(1.45,1.55,4.0,1.65)]))
    if W>=450:expected=[(1.45,1.55,4.0,1.65),(.25,-4.15,4.5,1.9)]
    for dx,dy,ww,hh in expected:
        mx=cx+dx*R;my=cy+dy*R
        x0=max(0,int(mx-ww*R/2));x1=min(W,int(mx+ww*R/2))
        y0=max(0,int(my-hh*R/2));y1=min(H,int(my+hh*R/2))
        if x1<=x0 or y1<=y0:continue
        value=_ocr_percent_crop(img[y0:y1,x0:x1])
        if value:return value,(x0,y0,x1,y1)
    return None,None

def find_level(img,a):
    """Level OCR: mint tile in grid or small УР.7/УР.8 text in cargo rows."""
    hsv=cv2.cvtColor(img,cv2.COLOR_BGR2HSV);H,W=hsv.shape[:2]
    mask=((hsv[:,:,0]>=65)&(hsv[:,:,0]<=110)&(hsv[:,:,1]>35)&(hsv[:,:,2]>175)).astype(np.uint8)*255
    cnts,_=cv2.findContours(cv2.morphologyEx(mask,cv2.MORPH_CLOSE,np.ones((2,2),np.uint8)),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    cx,cy,R=a['cx'],a['cy'],a['R'];cands=[]
    for c in cnts:
        x,y,w,h=cv2.boundingRect(c)
        if not(.40*R<=w<=1.5*R and .40*R<=h<=1.5*R and .55<=w/h<=1.55):continue
        dx=(x+w/2-cx)/R;dy=(y+h/2-cy)/R
        if -3.0<=dx<=-.7 and 2.0<=dy<=4.4:cands.append((math.hypot(dx+2.0,dy-3.35),(x,y,x+w,y+h)))
    for _,box in sorted(cands,key=lambda z:z[0])[:3]:
        x0,y0,x1,y1=box;inset=2;x0+=inset;y0+=inset;x1-=inset;y1-=inset
        crop=img[y0:y1,x0:x1]
        try:
            import pytesseract
            g=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY);g=cv2.resize(g,None,fx=10,fy=10,interpolation=cv2.INTER_CUBIC)
            variants=[g,cv2.threshold(g,0,255,cv2.THRESH_BINARY+cv2.THRESH_OTSU)[1],cv2.threshold(g,0,255,cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU)[1]]
            votes=[]
            for v in variants:
                for psm in (8,10,13):
                    txt=pytesseract.image_to_string(v,config=f'--psm {psm} -c tessedit_char_whitelist=0123456789')
                    m=re.search(r'(?<!\d)(10|[1-9])(?!\d)',txt)
                    if m:votes.append(m.group(1))
            if votes:
                from collections import Counter
                value,count=Counter(votes).most_common(1)[0]
                if count>=2:return value,box
        except Exception:pass
    # Cargo/list: the label "УР. 7" or "УР. 8" is to the left of the anchor.
    x0=max(0,int(cx-10.2*R));x1=max(0,int(cx-7.0*R))
    for offset,height in ((-.25,.50),(-.60,.55)):
        y0=max(0,int(cy+offset*R));y1=min(H,int(y0+height*R))
        if x1<=x0 or y1<=y0:continue
        crop=img[y0:y1,x0:x1]
        try:
            import pytesseract
            g=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY);g=cv2.resize(g,None,fx=8,fy=8,interpolation=cv2.INTER_CUBIC)
            votes=[]
            for psm in (11,6,7):
                t=pytesseract.image_to_string(g,config=f'--psm {psm} -c tessedit_char_whitelist=0123456789')
                m=re.search(r'(?<!\d)(10|[1-9])(?!\d)',t)
                if m:votes.append(m.group(1))
            if votes:
                from collections import Counter
                value,count=Counter(votes).most_common(1)[0]
                return value,(x0,y0,x1,y1)
        except Exception:pass
    return None,None


def find_level_debug_overlay(img,a):
    """Fallback for tiny cargo-list screenshots where level is rendered as 'УР. 8'.
    All crops are relative to screenshot dimensions and anchor radius, not pixels.
    A second wider vertical crop is used only when the first crop has no stable vote.
    """
    H,W=img.shape[:2]; cx,cy,R=a['cx'],a['cy'],a['R']
    import pytesseract
    from collections import Counter
    # First crop: narrow, centered on the level line in the left text column.
    x0=max(0,int(W*.12)); x1=min(W,int(W*.20))
    y0=max(0,int(cy-.75*R)); y1=min(H,int(cy+.25*R))
    crop=img[y0:y1,x0:x1]
    votes=[]
    if crop.size:
        gray=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY)
        for scale in (8,10):
            enlarged=cv2.resize(gray,None,fx=scale,fy=scale,interpolation=cv2.INTER_CUBIC)
            for th in (cv2.THRESH_BINARY+cv2.THRESH_OTSU,
                       cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU):
                binary=cv2.threshold(enlarged,0,255,th)[1]
                for psm in (7,10):
                    txt=pytesseract.image_to_string(binary,config=f'--psm {psm} -c tessedit_char_whitelist=0123456789').strip()
                    m=re.fullmatch(r'(10|[1-9])',txt)
                    if m:votes.append(m.group(1))
    counts=Counter(votes)
    value,count=counts.most_common(1)[0] if counts else (None,0)
    if count>=2:return value,(x0,y0,x1,y1)

    # Second crop: taller; useful when the lower row's level glyph is partially
    # obscured by colored debug annotations. Never use this to override a stable
    # first-crop result, and require repeat agreement to avoid guessing.
    x0=max(0,int(W*.115)); x1=min(W,int(W*.195))
    y0=max(0,int(cy-.55*R)); y1=min(H,int(cy+.70*R))
    crop=img[y0:y1,x0:x1]
    votes=[]
    if crop.size:
        gray=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY)
        enlarged=cv2.resize(gray,None,fx=10,fy=10,interpolation=cv2.INTER_CUBIC)
        for th in (cv2.THRESH_BINARY+cv2.THRESH_OTSU,
                   cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU):
            binary=cv2.threshold(enlarged,0,255,th)[1]
            for psm in (7,10):
                txt=pytesseract.image_to_string(binary,config=f'--psm {psm} -c tessedit_char_whitelist=0123456789').strip()
                m=re.fullmatch(r'(10|[1-9])',txt)
                if m:votes.append(m.group(1))
    counts=Counter(votes)
    value,count=counts.most_common(1)[0] if counts else (None,0)
    if count>=2:return value,(x0,y0,x1,y1)
    return None,None

def find_quantum(img,a,percent_box=None):
    """Detect a square quantum module badge at its relative UI location.
    The badge may be dark or light and can be smaller than one ring radius on
    compressed cargo screenshots. Uses local square-window texture and contrast,
    not orbit dots or a fixed dot-count.
    """
    gray=cv2.cvtColor(img,cv2.COLOR_BGR2GRAY);hsv=cv2.cvtColor(img,cv2.COLOR_BGR2HSV)
    H,W=gray.shape;cx,cy,R=a['cx'],a['cy'],a['R']
    layout='grid'
    if percent_box:
        px=(percent_box[0]+percent_box[2])/2;py=(percent_box[1]+percent_box[3])/2
        if (px-cx)/R>.6 and (py-cy)/R>.5:layout='cargo'
    if layout=='cargo':
        # Module badge is to the right of the artifact, approximately centered
        # vertically; cargo screenshots scale this icon down substantially.
        cx_offsets=np.arange(1.75,2.65,.12); cy_offsets=np.arange(-.42,.48,.12)
        side_scales=(.78,.86,.94,1.02,1.10)
    else:
        cx_offsets=np.arange(.75,2.15,.14); cy_offsets=np.arange(-3.25,-1.45,.14)
        side_scales=(.68,.82,.96,1.10,1.24)
    candidates=[]
    for dx in cx_offsets:
      for dy in cy_offsets:
       mx=cx+dx*R;my=cy+dy*R
       for ss in side_scales:
        side=max(7,int(round(ss*R)));x0=int(round(mx-side/2));y0=int(round(my-side/2));x1=x0+side;y1=y0+side
        if x0<0 or y0<0 or x1>W or y1>H:continue
        patch=gray[y0:y1,x0:x1];hp=hsv[y0:y1,x0:x1]
        mean=float(patch.mean());std=float(patch.std());
        # A badge is a dark/white square with a colored icon. Reject plain
        # background tiles, orbit circles, and glowing ring fragments.
        dark=(mean<65 and std>18)
        light=(mean>145 and std>16)
        gray_tile=(90<=mean<=150 and std>22)
        if not(dark or light or gray_tile):continue
        colored=((hp[:,:,1]>35)&(hp[:,:,2]>45)).mean()
        bright=(patch>115).mean(); verydark=(patch<45).mean()
        if dark and not (colored>.045 and bright>.025 and verydark>.45):continue
        if light and not (colored>.008 and std>18 and bright>.42):continue
        if gray_tile and not (bright>.62):continue
        # Edge/corner contrast and texture are useful against rounded ring nodes.
        edge=cv2.Canny(patch,35,90);edge_ratio=float((edge>0).mean())
        if edge_ratio<.045:continue
        if gray_tile and edge_ratio<.12:continue
        # Local square edges should have higher contrast than the adjacent card.
        ringpad=max(2,int(side*.18));ox0=max(0,x0-ringpad);oy0=max(0,y0-ringpad);ox1=min(W,x1+ringpad);oy1=min(H,y1+ringpad)
        outside=gray[oy0:oy1,ox0:ox1].copy()
        outside[y0-oy0:y1-oy0,x0-ox0:x1-ox0]=0
        vals=outside[outside>0]
        outmean=float(vals.mean()) if vals.size else mean
        contrast=abs(mean-outmean)
        # Score textured icon patch, square-ish edges, and badge/background contrast.
        score=std*.45+edge_ratio*150+contrast*.65+colored*100
        if dark:score+=min(25,verydark*25)
        if light or gray_tile:score+=min(18,bright*18)
        # Penalize windows away from the expected square badge center.
        ex,ey=(2.22,0.0) if layout=='cargo' else (1.48,-2.45)
        score-=35*math.hypot(dx-ex,dy-ey)
        box=(x0,y0,x1,y1)
        # A quantum square must not overlap the percentage pill itself; this
        # rejects false badges on transport/detail cards where only a percent
        # label exists in the upper-right zone.
        if percent_box:
            px0,py0,px1,py1=percent_box
            iw=max(0,min(x1,px1)-max(x0,px0));ih=max(0,min(y1,py1)-max(y0,py0))
            if (iw*ih)/(side*side)>.12:continue
        tone='Темное' if dark else 'Светлое'
        candidates.append((score,box,tone,dx,dy,ss))
    if not candidates:return False,None,None
    candidates.sort(key=lambda z:z[0],reverse=True)
    best=candidates[0]
    # Avoid choosing a square window on a ring node: require a clearly textured
    # module icon, and suppress near-duplicate window variants.
    if best[0]<32:return False,None,None
    score,box,tone,*_=best
    return True,tone,box

def get_debug_font(size):
    from PIL import ImageFont
    candidates=["C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/Arial.ttf",
               "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "DejaVuSans.ttf"]
    for fp in candidates:
        try:return ImageFont.truetype(fp,size)
        except OSError:pass
    return ImageFont.load_default()

def debug_draw(img, artifacts):
    # Preserve the old debug look: box around anchor, and separate boxes/labels for fields.
    from PIL import Image, ImageDraw
    pil=Image.fromarray(cv2.cvtColor(img,cv2.COLOR_BGR2RGB)); dr=ImageDraw.Draw(pil)
    font=get_debug_font(max(10,round(img.shape[1]/90)))
    palette={'anchor':(0,255,80),'bad':(255,45,45),'pill':(70,220,255),
             'level':(255,220,0),'quantum':(220,80,255),'low':(255,165,0)}
    def label(x,y,text,color):
        x=max(1,min(x,img.shape[1]-2));y=max(1,min(y,img.shape[0]-2))
        bb=dr.textbbox((x,y),text,font=font); dr.rectangle(bb,fill=(5,8,12));dr.text((x,y),text,fill=color,font=font)
    for i,item in enumerate(artifacts,1):
        a=item['anchor']; x0,y0,x1,y1=bounds(a,pad=1.22)
        col=palette['anchor'] if a['score']>=.50 else palette['low']
        dr.rectangle((x0,y0,x1,y1),outline=col,width=3)
        label(x0+2,max(1,y0-12),f"#{i} {item.get('type','?')}",col)
        # Central anchor circle is visible, but ring-count is not used as a detection condition.
        dr.ellipse((int(a['cx']-a['R']),int(a['cy']-a['R']),int(a['cx']+a['R']),int(a['cy']+a['R'])),outline=col,width=2)
        for key,box,textv,c in [('percent',item.get('percent_box'),f"%={item.get('percent') or '??'}",palette['pill']),
                                ('level',item.get('level_box'),f"УР.{item.get('level') or '??'}",palette['level']),
                                ('quantum',item.get('quantum_box'),f"Q+ {'т' if item.get('tone')=='Темное' else 'с' if item.get('tone')=='Светлое' else '?'}",palette['quantum'])]:
            if box:
                bx0,by0,bx1,by1=box;dr.rectangle((bx0,by0,bx1,by1),outline=c,width=2)
                label(bx0,by0-max(16,font.size if hasattr(font,'size') else 14),textv,c)
        if item.get('status')!='OK':label(x1-9,max(1,y0-12),'!',palette['bad'])
    # small legend, similar to earlier version
    legend1=f"Артефактов: {len(artifacts)} | рамка=артефакт"
    legend2="Голубая: % | Желтая: уровень | Фиолетовая: улучшение"
    dr.rectangle((4,4,img.shape[1]-5,42),fill=(0,0,0));dr.text((9,5),legend1,fill=(230,230,230),font=font);dr.text((9,22),legend2,fill=(230,230,230),font=font)
    if not artifacts:dr.text((12,45),'АРТЕФАКТЫ НЕ НАЙДЕНЫ',fill=palette['bad'],font=font)
    return cv2.cvtColor(np.array(pil),cv2.COLOR_RGB2BGR)


def looks_like_debug_overlay(img):
    """Detect this parser's black status banner so it is not OCRed as game UI."""
    gray=cv2.cvtColor(img,cv2.COLOR_BGR2GRAY)
    top=gray[:min(42,gray.shape[0]),:]
    return (float(np.mean(top<25))>.60 and float(np.mean(top>180))>.012 and float(np.std(top))>24)

def process(path,debug_dir):
    raw=imread(path)
    if raw is None:
        print(f'[ERROR] Cannot read image: {path}')
        return []
    img=resize_for_detection(raw)
    debug_source=looks_like_debug_overlay(img)
    anchors=detect_anchors(img)
    artifacts=[]; rows=[]
    hsv=cv2.cvtColor(img,cv2.COLOR_BGR2HSV)
    for i,a in enumerate(anchors,1):
        color,hue=ring_color(hsv,a)
        if debug_source:
            # OCR percentages from the actual mint badge even on annotated debug
            # screenshots. Quantum detection remains disabled here because colored
            # parser boxes can mimic a module badge; level uses the label crop.
            pct,pbox=find_percent(img,a)
            lvl,lbox=find_level_debug_overlay(img,a)
            has,tone,qbox=False,None,None
        else:
            pct,pbox=find_percent(img,a)
            lvl,lbox=find_level(img,a)
            if not lvl:
                lvl,lbox=find_level_debug_overlay(img,a)
            has,tone,qbox=find_quantum(img,a,pbox)
        pct_text=f'+{pct}%' if pct else ''
        row={'Имя файла':path.name,'Тип':COLOR_TYPES.get(color,'Неизвестно'),'Процент':pct_text,
             'Уровень':lvl or '', 'Улучшение':'Есть' if has else 'Нет','Тон':tone or '', 'Модуль':'',
             'Статус':'ПРОВЕРИТЬ' if (a['score'] < .50 or not pct or not lvl or has) else 'OK'}
        rows.append(row)
        artifacts.append({'anchor':a,'color':color,'hue':hue,'type':row['Тип'],'percent':pct,'percent_text':pct_text,'level':lvl,'has_quantum':has,'quantum':'Есть' if has else 'Нет',
                         'tone':tone,'module':'Неизвестно' if has else None,'module_score':0.0,'percent_box':pbox,'level_box':lbox,'quantum_box':qbox,'row':row,'status':row['Статус']})
    print(f"\n{path.name}")
    if not artifacts:
        print("  артефакты не найдены")
    for i,item in enumerate(artifacts,1):
        a=item['anchor'];r=item['row']; hue=item.get('hue')
        color_text=f"{item['color']}(h={hue})" if hue is not None else item['color']
        pct=r['Процент'].replace('%','').replace('+','') if r['Процент'] else 'None'
        level=r['Уровень'] if r['Уровень'] else 'None'
        quantum='да' if item['has_quantum'] else 'нет'
        tone=r['Тон'] if r['Тон'] else 'None'
        module='None' if not item['has_quantum'] else f"Неизвестно({item['module_score']:.2f})"
        warnings=[]
        if a['score']<.50:warnings.append('низкая уверенность якоря')
        if not item['percent']:warnings.append('процент не распознан')
        if not item['level']:warnings.append('уровень не распознан')
        if item['has_quantum']:warnings.append('иконка модуля не распознана')
        print(f"  #{i}: цвет={color_text} тип={r['Тип']} %={pct} ур={level} улучш={quantum} тон={tone} модуль={module}" + (f"  [!] {'; '.join(warnings)}" if warnings else ""))
    if debug_dir:
        outdir=Path(debug_dir)
        outdir.mkdir(parents=True,exist_ok=True)
        dbg=debug_draw(img,artifacts)
        target=outdir/(path.stem+'_debug.png')
        imwrite(target,dbg)
        report=outdir/(path.stem+'_debug.txt')
        with report.open('w',encoding='utf-8') as f:
            f.write(f'Image: {path.name}\nResolution: {raw.shape[1]}x{raw.shape[0]}\nDebug-overlay input: {debug_source}\nAnchors: {len(artifacts)}\n\n')
            for i,item in enumerate(artifacts,1):
                a=item['anchor']; r=item['row']
                f.write(f'#{i} color={item.get("color")} hue={item.get("hue")} center=({a["cx"]:.1f},{a["cy"]:.1f}) radius={a["R"]:.1f} score={a["score"]:.3f}\n')
                for col in ['Тип','Процент','Уровень','Улучшение','Тон','Модуль','Статус']:
                    f.write(f'  {col}: {r[col] or "NOT FOUND"}\n')
                f.write(f'  boxes: anchor={bounds(a)} percent={item["percent_box"]} level={item["level_box"]} quantum={item["quantum_box"]}\n\n')
        print(f'  [DEBUG] Overlay saved: {target.resolve()}')
        print(f'  [DEBUG] Full report saved: {report.resolve()}')
    return rows

def main():
    ap=argparse.ArgumentParser(description='Парсер артефактов со скриншотов')
    ap.add_argument('folder', help='Папка со скриншотами')
    ap.add_argument('--out', default='artifacts.csv', help='Путь к CSV')
    ap.add_argument('--debug', action='store_true', help='Сохранять debug-изображения')
    ap.add_argument('--debug-dir', default='debug', help='Папка debug-изображений (default: ./debug)')
    ap.add_argument('--sep', default=';', help='Разделитель CSV')
    ap.add_argument('--tesseract-cmd', default=None, help='Полный путь к tesseract.exe (Windows)')
    args=ap.parse_args()
    if args.tesseract_cmd:
        tcmd=Path(args.tesseract_cmd)
        if not tcmd.is_file():
            sys.exit(f'Tesseract executable not found: {tcmd}')
        try:
            import pytesseract
            pytesseract.pytesseract.tesseract_cmd=str(tcmd)
        except ImportError:
            sys.exit('OCR dependency missing. Install it: pip install pytesseract')
    folder=Path(args.folder)
    if not folder.is_dir(): sys.exit(f'Folder not found: {folder}')
    files=sorted(p for p in folder.iterdir() if p.suffix.lower() in ('.png','.jpg','.jpeg','.webp','.bmp'))
    if not files:sys.exit('No image files found')
    rows=[]
    for f in files: rows+=process(f,args.debug_dir if args.debug else None)
    cols=['Имя файла','Тип','Процент','Уровень','Улучшение','Тон','Модуль','Статус']
    with open(args.out,'w',newline='',encoding='utf-8-sig') as fp:
        w=csv.DictWriter(fp,fieldnames=cols,delimiter=args.sep);w.writeheader();w.writerows(rows)
    print(f'\n[CSV] Saved: {Path(args.out).resolve()} ({len(rows)} records)')
    if args.debug: print(f'[DEBUG] Folder: {Path(args.debug_dir).resolve()}')
if __name__=='__main__':main()
