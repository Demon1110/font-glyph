#!/usr/bin/env python3
"""
反编译「字体反爬」混淆字体，输出「码点 -> 真实字符」字典（JSON）。

原理
----
混淆字体通常只打乱 cmap：网页里出现的是私有区码点（如 U+6A4B），
而字形名（uniXXXX / AGL 名）仍保留真实字符。本脚本分两步：

1. 字形名解析：cmap 码点 -> 字形名 -> Unicode 字符。
2. 渲染校验：按字形索引把每个混淆字形渲染成图，与候选字符在参考字体
   （默认微软雅黑）中的渲染结果做归一化相关性比对。若字形名也被打乱，
   则以渲染匹配结果为准，并在控制台标出不一致项。

用法
----
python decode_obfuscated_font.py <font.woff|ttf|otf> [-o out.json] [--ref msyh.ttc] [--size 64]

依赖：fonttools、Pillow
"""
import argparse
import json
import os
import sys

from fontTools.agl import AGL2UV
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
from PIL import Image, ImageDraw, ImageFont

DEFAULT_REF_CANDIDATES = [
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\simsun.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]

# 注入合成 cmap 时使用的起始码点（BMP 私有区）
SYNTH_BASE = 0xE000


def glyph_name_to_char(gname):
    """字形名 -> 字符。支持 uniXXXX / uXXXX(>BMP) / AGL 标准名。"""
    if gname.startswith("uni") and len(gname) >= 7 and len(gname[3:]) % 4 == 0:
        try:
            return "".join(chr(int(gname[i:i + 4], 16)) for i in range(3, len(gname), 4))
        except ValueError:
            return None
    if gname.startswith("u") and len(gname) > 5 and gname[1:].isalnum():
        try:
            return chr(int(gname[1:], 16))
        except ValueError:
            return None
    if gname in AGL2UV:
        return chr(AGL2UV[gname])
    return None


def build_synth_cmap(font_path, tmp_path):
    """另存一份字体，cmap 替换为 SYNTH_BASE+glyphIndex -> glyph，便于按字形索引渲染。"""
    f = TTFont(font_path)
    f.flavor = None
    sub = CmapSubtable.newSubtable(4)
    sub.platformID, sub.platEncID, sub.language = 3, 1, 0
    sub.cmap = {SYNTH_BASE + i: g for i, g in enumerate(f.getGlyphOrder())}
    f["cmap"].tables = [sub]
    f.save(tmp_path)
    return tmp_path


def render(font, ch):
    img = Image.new("L", (160, 160), 0)
    ImageDraw.Draw(img).text((40, 40), ch, font=font, fill=255)
    bbox = img.getbbox()
    if not bbox:
        return None
    return img.crop(bbox).resize((48, 48), Image.BILINEAR)


def vec(img):
    px = list(img.getdata())
    m = sum(px) / len(px)
    v = [p - m for p in px]
    n = sum(x * x for x in v) ** 0.5
    return [x / n for x in v] if n else v


def similarity(a, b):
    return sum(x * y for x, y in zip(a, b))


def find_ref_font(explicit):
    if explicit:
        return explicit
    for p in DEFAULT_REF_CANDIDATES:
        if os.path.exists(p):
            return p
    return None


def decode(font_path, ref_path=None, size=64, verify=True):
    font = TTFont(font_path)
    cmap = font.getBestCmap() or {}
    if not cmap:
        raise SystemExit("字体中没有可用的 cmap 表")
    glyph_order = font.getGlyphOrder()

    candidates = sorted({c for g in glyph_order if (c := glyph_name_to_char(g))})
    rows = []
    for cp, gname in sorted(cmap.items()):
        rows.append({
            "code": "U+%04X" % cp,
            "glyph": gname,
            "name_char": glyph_name_to_char(gname),
            "match_char": None,
            "score": None,
        })

    if not verify:
        return rows, None

    ref_path = find_ref_font(ref_path)
    if not ref_path:
        print("[warn] 未找到参考字体，跳过渲染校验", file=sys.stderr)
        return rows, None

    import tempfile
    tmp = os.path.join(tempfile.gettempdir(), "obf_synth_%d.ttf" % os.getpid())
    try:
        build_synth_cmap(font_path, tmp)
        obf_font = ImageFont.truetype(tmp, size)
    finally:
        pass
    ref_font = ImageFont.truetype(ref_path, size)

    ref_vecs = {}
    for c in candidates:
        im = render(ref_font, c)
        if im is not None:
            ref_vecs[c] = vec(im)

    index_of = {g: i for i, g in enumerate(glyph_order)}
    for r in rows:
        im = render(obf_font, chr(SYNTH_BASE + index_of[r["glyph"]]))
        if im is None:
            continue
        ov = vec(im)
        best, best_s = None, -1.0
        for c, rv in ref_vecs.items():
            s = similarity(ov, rv)
            if s > best_s:
                best, best_s = c, s
        r["match_char"], r["score"] = best, round(best_s, 3)
    try:
        os.remove(tmp)
    except OSError:
        pass
    return rows, ref_path


def main():
    ap = argparse.ArgumentParser(description="反编译混淆字体，输出码点->字符字典 JSON")
    ap.add_argument("font", help="混淆字体文件 (.woff/.woff2/.ttf/.otf)")
    ap.add_argument("-o", "--output", help="输出 JSON 路径，默认与字体同名 .font_map.json")
    ap.add_argument("--ref", help="参考字体路径（默认自动查找微软雅黑 / Noto CJK / 苹方）")
    ap.add_argument("--size", type=int, default=64, help="渲染字号，默认 64")
    ap.add_argument("--no-verify", action="store_true", help="跳过渲染校验，仅按字形名解析")
    ap.add_argument("--full", action="store_true", help="输出详细信息（字形名、匹配字符、相似度）")
    args = ap.parse_args()

    rows, ref_path = decode(args.font, args.ref, args.size, verify=not args.no_verify)

    mismatches = [r for r in rows if r["match_char"] is not None and r["match_char"] != r["name_char"]]
    resolved = []
    for r in rows:
        # 字形名不可信时以渲染匹配结果为准
        final = r["name_char"] if r["match_char"] is None or r["name_char"] == r["match_char"] else r["match_char"]
        r["char"] = final
        resolved.append(r)

    print("码点数: %d  参考字体: %s" % (len(rows), ref_path or "无"), file=sys.stderr)
    print("字形名解析与渲染匹配一致: %d / %d" % (len(rows) - len(mismatches), len(rows)), file=sys.stderr)
    for r in mismatches:
        print("  [!] %s %s  name=%s  match=%s  score=%s" % (
            r["code"], r["glyph"], r["name_char"], r["match_char"], r["score"]), file=sys.stderr)

    out = args.output or os.path.splitext(args.font)[0] + ".font_map.json"
    if args.full:
        data = resolved
    else:
        data = {r["code"]: r["char"] for r in resolved}
    with open(out, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
    print("已写入: %s" % out, file=sys.stderr)


if __name__ == "__main__":
    main()
