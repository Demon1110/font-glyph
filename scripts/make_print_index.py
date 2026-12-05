#!/usr/bin/env python3
"""生成「字体侦探」用的字形指纹库。

思路：浏览器端的截图会先被 image-grid.js 归一化成 32x32 的墨迹格，
这里用同一套归一化规则把每款字体的每个常用字也压成 16x16 的格子，
量化成 4 bit 存起来。前端只要下载「这一个字」对应的指纹（约 4 KB），
就能和 33 款字体逐一比对，不需要下载任何字体文件。

输出：
  data/print/index.json      字体顺序、分类、字符集信息
  data/print/<码点>.bin      单字指纹，33 款字体 x 128 字节
  data/print/demo.png        示例图（取自其中一款字体）

用法：
  python scripts/make_print_index.py                 # 全量 GB2312 一级字
  python scripts/make_print_index.py --limit 300     # 先跑一小批看效果
  python scripts/make_print_index.py --eval          # 生成后做一次召回率自测
"""

import argparse
import json
import math
import os
import random
import sys
import time

from PIL import Image, ImageDraw, ImageFilter, ImageFont
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONTS_DIR = os.path.join(ROOT, "fonts")
OUT_DIR = os.path.join(ROOT, "data", "print")

GRID = 16          # 指纹边长
RENDER = 96        # 渲染字号，够大就行，后面统一缩
PAD = 14
MAGIC = b"FGP1"


def gb2312_level1():
    """GB2312 一级汉字（3755 个），和前端 gb2312Chars(1) 同一批字。"""
    out = []
    for hi in range(0xB0, 0xD8):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode("gb2312")
            except UnicodeDecodeError:
                continue
            if "\u4e00" <= ch <= "\u9fff":
                out.append(ch)
    return out


def load_fonts():
    with open(os.path.join(FONTS_DIR, "fonts.json"), "r", encoding="utf-8") as f:
        meta = json.load(f)
    cats = {c["key"]: c["label"] for c in meta["categories"]}
    fonts = []
    for item in meta["fonts"]:
        path = os.path.join(FONTS_DIR, item["file"])
        if not os.path.exists(path):
            print(f"  - 跳过缺失文件 {item['file']}")
            continue
        fonts.append({
            "file": item["file"],
            "name": item["name"],
            "cat": item["cat"],
            "catLabel": cats.get(item["cat"], item["cat"]),
            "path": path,
        })
    return fonts


def coverage(path):
    """字体 cmap 覆盖的码点集合；读失败就返回空集（该字体整批跳过）。"""
    try:
        from fontTools.ttLib import TTFont
    except ImportError:
        print("! 没装 fontTools，跳过 cmap 检查，缺字会渲染成豆腐块")
        return None
    try:
        tt = TTFont(path, lazy=True, fontNumber=0)
        cps = set()
        for table in tt["cmap"].tables:
            if table.isUnicode():
                cps.update(table.cmap.keys())
        tt.close()
        return cps
    except Exception as e:  # noqa: BLE001
        print(f"  ! cmap 读取失败 {os.path.basename(path)}: {e}")
        return None


def otsu_threshold(arr):
    """和前端 detective.js 里同一个大津法，用来找墨迹外接框。"""
    hist = np.bincount(arr.ravel(), minlength=256).astype(np.float64)
    total = hist.sum()
    idx = np.arange(256, dtype=np.float64)
    sum_all = (hist * idx).sum()
    wb = np.cumsum(hist)
    sum_b = np.cumsum(hist * idx)
    wf = total - wb
    var = np.zeros(256)
    valid = (wb > 0) & (wf > 0)
    mb = np.zeros(256)
    mf = np.zeros(256)
    mb[valid] = sum_b[valid] / wb[valid]
    mf[valid] = (sum_all - sum_b[valid]) / wf[valid]
    var[valid] = wb[valid] * wf[valid] * (mb[valid] - mf[valid]) ** 2
    return int(np.argmax(var))


def normalize(img):
    """墨迹图 -> 32x32 -> 16x16。

    逐像素复刻 image-grid.js 的那套面积平均（整像素窗口、不加权），
    用积分图算矩形和，结果和浏览器端完全同口径。
    两边必须一模一样，否则同一个字自己和自己都只有 0.6 的相似度。
    """
    arr = np.asarray(img, dtype=np.uint8)
    t = otsu_threshold(arr)
    mask = arr > t
    ys, xs = np.nonzero(mask)
    if not len(xs):
        return None
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bw = x1 - x0 + 1
    bh = y1 - y0 + 1
    s = 32.0 / max(bw, bh)
    dw = max(1.0, bw * s)
    dh = max(1.0, bh * s)
    ox = (32 - dw) / 2
    oy = (32 - dh) / 2

    a = arr.astype(np.float32) / 255.0
    ii = np.zeros((a.shape[0] + 1, a.shape[1] + 1), np.float32)
    ii[1:, 1:] = a.cumsum(0).cumsum(1)

    def band(o, d, src0, srcn):
        lo = np.full(32, -1, dtype=np.int32)
        hi = np.full(32, -1, dtype=np.int32)
        for g in range(32):
            p0 = o + g
            p1 = p0 + 1
            if p1 <= o or p0 >= o + d:
                continue
            f0 = max(p0, o)
            f1 = min(p1, o + d)
            lo[g] = max(0, int(np.floor(src0 + (f0 - o) / s)))
            hi[g] = min(srcn - 1, int(np.ceil(src0 + (f1 - o) / s)) - 1)
        return lo, hi

    ylo, yhi = band(oy, dh, y0, arr.shape[0])
    xlo, xhi = band(ox, dw, x0, arr.shape[1])
    ok = (ylo >= 0) & (yhi >= ylo)
    okl = (xlo >= 0) & (xhi >= xlo)
    if not ok.any() or not okl.any():
        return None

    y0i = np.where(ok, ylo, 0)
    y1i = np.where(ok, yhi + 1, 0)
    x0i = np.where(okl, xlo, 0)
    x1i = np.where(okl, xhi + 1, 0)

    sums = (ii[np.ix_(y1i, x1i)] - ii[np.ix_(y0i, x1i)]
            - ii[np.ix_(y1i, x0i)] + ii[np.ix_(y0i, x0i)])
    cnt = (y1i - y0i)[:, None] * (x1i - x0i)[None, :]
    out = np.zeros((32, 32), np.float32)
    nz = (cnt > 0) & ok[:, None] & okl[None, :]
    out[nz] = np.minimum(255.0, sums[nz] / cnt[nz] * 255.0)

    small = out.reshape(16, 2, 16, 2).mean(axis=(1, 3))
    return Image.fromarray(np.clip(small, 0, 255).astype(np.uint8))


def pack(grid_img):
    """16x16 灰度 -> 128 字节 4bit。"""
    data = grid_img.tobytes()
    out = bytearray(GRID * GRID // 2)
    for i in range(0, len(data), 2):
        hi = min(15, int(round(data[i] * 15 / 255)))
        lo = min(15, int(round(data[i + 1] * 15 / 255)))
        out[i // 2] = (hi << 4) | lo
    return bytes(out)


def render_char(font, ch):
    img = Image.new("L", (RENDER + PAD * 2, RENDER + PAD * 2), 0)
    ImageDraw.Draw(img).text((PAD, PAD), ch, font=font, fill=255)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="只跑前 N 个字，调试用")
    ap.add_argument("--eval", action="store_true", help="跑完做召回率自测")
    args = ap.parse_args()

    t0 = time.time()
    fonts = load_fonts()
    print(f"字体 {len(fonts)} 款")

    chars = gb2312_level1()
    if args.limit:
        chars = chars[: args.limit]
    print(f"字符 {len(chars)} 个")

    faces = []
    covers = []
    usable = []
    for f in fonts:
        try:
            face = ImageFont.truetype(f["path"], RENDER)
        except Exception as e:  # noqa: BLE001
            print(f"  - 跳过打不开的字体 {f['file']}: {e}")
            continue
        usable.append(f)
        faces.append(face)
        covers.append(coverage(f["path"]))
    fonts = usable
    print(f"可用字体 {len(fonts)} 款")

    os.makedirs(OUT_DIR, exist_ok=True)
    total = 0
    skipped = 0
    width = 0
    for idx, ch in enumerate(chars):
        cp = ord(ch)
        cells = []
        for i, face in enumerate(faces):
            cov = covers[i]
            if cov is not None and cp not in cov:
                cells.append(bytes(GRID * GRID // 2))
                continue
            try:
                grid = normalize(render_char(face, ch))
            except Exception:  # noqa: BLE001  个别字形的复合轮廓坏了，当缺字处理
                grid = None
            if grid is None:
                cells.append(bytes(GRID * GRID // 2))
                continue
            cells.append(pack(grid))
        blob = bytes([v for c in cells for v in c])
        width = max(width, len(cells[0]) if cells else 0)
        path = os.path.join(OUT_DIR, f"{cp:04x}.bin")
        with open(path, "wb") as fh:
            fh.write(MAGIC)
            fh.write(bytes([GRID]))
            fh.write(bytes([len(fonts)]))
            fh.write(blob)
        total += 1
        if idx % 100 == 0 or idx == len(chars) - 1:
            el = time.time() - t0
            print(f"  {idx + 1}/{len(chars)}  {el:.1f}s", flush=True)

    meta = {
        "version": 1,
        "grid": GRID,
        "charset": "gb2312-level1",
        "cellBytes": GRID * GRID // 2,
        "fonts": [
            {"file": f["file"], "name": f["name"], "cat": f["cat"], "catLabel": f["catLabel"]}
            for f in fonts
        ],
        "count": total,
        "builtAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    with open(os.path.join(OUT_DIR, "index.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, ensure_ascii=False, indent=2)

    make_demo(faces[0], fonts[0], chars)
    print(f"完成：{total} 个字，用时 {time.time() - t0:.1f}s，输出 {OUT_DIR}")

    if args.eval:
        evaluate(fonts, faces, covers, chars)


def make_demo(face, font, chars):
    """用第一款字体做一张示例图，页面上点「试试示例」直接加载。"""
    ch = "天"
    img = Image.new("RGB", (320, 320), (250, 249, 245))
    d = ImageDraw.Draw(img)
    big = ImageFont.truetype(font["path"], 240)
    d.text((160, 150), ch, font=big, fill=(28, 30, 38), anchor="mm")
    img = img.filter(ImageFilter.GaussianBlur(0.6))
    img.save(os.path.join(OUT_DIR, "demo.png"))


def evaluate(fonts, faces, covers, chars):
    """把每款字体的字重新渲染成「截图」（缩放+模糊+噪声），看能不能认回自己。"""
    print("\n== 召回率自测 ==")
    random.seed(7)
    sample = random.sample(chars, min(120, len(chars)))
    hits1 = hits3 = 0
    total = 0
    margins = []
    t0 = time.time()
    for ch in sample:
        cp = ord(ch)
        q = Image.new("L", (GRID, GRID), 0)
        # 随机挑几款字体当「截图来源」
        for fi in random.sample(range(len(fonts)), min(6, len(fonts))):
            cov = covers[fi]
            if cov is not None and cp not in cov:
                continue
            face = ImageFont.truetype(fonts[fi]["path"], random.choice([48, 64, 80]))
            src = render_char(face, ch)
            src = src.resize((src.width // 2, src.height // 2), Image.BOX)
            src = src.filter(ImageFilter.GaussianBlur(random.choice([0, 0.4, 0.8])))
            grid = normalize(src)
            if grid is None:
                continue
            gv = [v for v in grid.tobytes()]
            scores = []
            for k in range(len(fonts)):
                path = os.path.join(OUT_DIR, f"{cp:04x}.bin")
                with open(path, "rb") as fh:
                    fh.seek(6 + k * 128)
                    cell = fh.read(128)
                if not any(cell):
                    continue
                uv = unpack(cell)
                scores.append((cosine(gv, uv), k))
            scores.sort(reverse=True)
            total += 1
            if scores and scores[0][1] == fi:
                hits1 += 1
            if any(k == fi for _, k in scores[:3]):
                hits3 += 1
            if len(scores) > 1:
                margins.append(scores[0][0] - scores[1][0])
    print(f"  样本 {total} 条（{time.time() - t0:.1f}s）")
    print(f"  Top1 {hits1}/{total} = {hits1 / max(1, total):.1%}")
    print(f"  Top3 {hits3}/{total} = {hits3 / max(1, total):.1%}")
    if margins:
        print(f"  平均分差 {sum(margins) / len(margins):.3f}")


def unpack(cell):
    out = []
    for b in cell:
        out.append((b >> 4) * 17)
        out.append((b & 15) * 17)
    return out


def cosine(a, b):
    dot = na = nb = 0.0
    for x, y in zip(a, b):
        dot += x * y
        na += x * x
        nb += y * y
    if not na or not nb:
        return 0.0
    return dot / math.sqrt(na * nb)


if __name__ == "__main__":
    sys.exit(main())