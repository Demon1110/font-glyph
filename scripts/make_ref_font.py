#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
生成服务端比对用的参考字体

反混淆要判断「这个字形长得像哪个字」，比的对像必须有标准字形。浏览器里用访问者的系统字体，
服务端没有，所以要从本机字体切一份只含常用字的子集带在身边。

字符集：ASCII + GB2312 一二级（6763 字）+ GB2312 符号区，生成后约 2–3 MB。

用法：
    python scripts/make_ref_font.py                       # 自动找微软雅黑 / 黑体 / 苹方 / Noto
    python scripts/make_ref_font.py --font C:/Windows/Fonts/simhei.ttf
    python scripts/make_ref_font.py --font C:/Windows/Fonts/msyh.ttc --font-number 0 -o api/ref/sans-sc.ttf

注意：切出来的字体是**本机商业字体**的衍生文件，只用于本地跑服务，不要提交到仓库
（.gitignore 里已经排除了 api/ref/*.ttf）。
"""

from __future__ import annotations

import argparse
import os
import sys

from fontTools.ttLib import TTFont
from fontTools.subset import Options, Subsetter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUT = os.path.join(ROOT, 'api', 'ref', 'sans-sc.ttf')

CANDIDATES = [
    ('C:/Windows/Fonts/msyh.ttc', 0, '微软雅黑'),
    ('C:/Windows/Fonts/msyh.ttf', 0, '微软雅黑'),
    ('C:/Windows/Fonts/simhei.ttf', 0, '黑体'),
    ('/System/Library/Fonts/PingFang.ttc', 0, '苹方'),
    ('/System/Library/Fonts/STHeiti Light.ttc', 0, '黑体-简'),
    ('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 0, 'Noto Sans CJK'),
    ('/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', 0, 'Noto Sans CJK'),
]


def gb2312_chars() -> list[str]:
    """ASCII + GB2312 汉字区 + 符号区，按 gbk 解码取，取不到的跳过"""
    out = [chr(c) for c in range(0x20, 0x7F)]
    for hi in range(0xB0, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode('gbk')
            except UnicodeDecodeError:
                continue
            if ch:
                out.append(ch)
    for hi in range(0xA1, 0xAA):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode('gbk')
            except UnicodeDecodeError:
                continue
            out.append(ch)
    # 去重并保序
    seen = set()
    uniq = []
    for ch in out:
        if ch not in seen:
            seen.add(ch)
            uniq.append(ch)
    return uniq


def pick_font(explicit: str | None):
    if explicit:
        return explicit, 0, os.path.basename(explicit)
    for path, idx, name in CANDIDATES:
        if os.path.exists(path):
            return path, idx, name
    raise SystemExit('找不到可用的中文字体，用 --font 指定一个 ttf / otf / ttc')


def main() -> int:
    ap = argparse.ArgumentParser(description='生成反混淆服务端用的参考字体子集')
    ap.add_argument('--font', help='源字体路径（ttf / otf / ttc）')
    ap.add_argument('--font-number', type=int, default=None, help='TTC 里的第几个字面，默认 0')
    ap.add_argument('-o', '--out', default=DEFAULT_OUT, help='输出路径，默认 api/ref/sans-sc.ttf')
    args = ap.parse_args()

    src, idx, name = pick_font(args.font)
    if args.font_number is not None:
        idx = args.font_number

    chars = gb2312_chars()
    print(f'源字体：{src}' + (f'（第 {idx} 个字面）' if src.lower().endswith(('ttc', 'otc')) else ''))
    print(f'字符集：{len(chars)} 个')

    font = TTFont(src, fontNumber=idx, lazy=True)
    opts = Options()
    opts.drop_tables += ['DSIG']
    opts.layout_features = ['*']
    opts.name_IDs = ['*']
    opts.name_languages = ['*']
    opts.notdef_outline = True
    opts.recalc_bounds = True
    opts.hinting = False
    subsetter = Subsetter(options=opts)
    subsetter.populate(text=''.join(chars))
    subsetter.subset(font)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    font.flavor = None
    font.save(args.out)
    size = os.path.getsize(args.out)
    print(f'写出：{args.out}  {size / 1024 / 1024:.2f} MB（来自 {name}）')
    print('提醒：这是本机商业字体的衍生文件，只用于本地跑服务，别提交进仓库。')
    return 0


if __name__ == '__main__':
    sys.exit(main())