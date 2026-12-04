#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 fonts/ 下的 TTF / OTF 转成 WOFF，并同步更新 fonts.json 里的路径与体积。

WOFF 是 zlib 压缩 + 原表结构不变的容器格式，opentype.js 1.3.4 可以直接解析，
所以页面上不用改任何代码就能用。压缩是无损的，字形、cmap、post 表名一个都不会少。

用法：
    python scripts/convert_to_woff.py              # 转换 fonts.json 里列出的全部字体
    python scripts/convert_to_woff.py --force      # 已有 .woff 也重新生成
    python scripts/convert_to_woff.py --update-manifest   # 顺手把 fonts.json 的路径改到 .woff

注意：
    - 转换属于对字体的修改，商业授权里标了「禁止修改」的字体不要转。
    - WOFF 体积通常是 TTF 的 45%~55%，但 opentype.js 解析时要多花 0.1~0.3 秒解压。
"""

import argparse
import json
import os
import sys
import time

from fontTools.ttLib import TTFont, TTLibError

# 这几款源文件本身有表结构问题，转成 WOFF 后 opentype.js 解析会抛
# "Offset is outside the bounds of the DataView"，所以保留原 TTF 直出。
#   QingNiaoHuaGuangFanWeiTi-2.ttf：maxp.numGlyphs=8686，但 loca 只有 8685 个字形
KEEP_TTF = {
    "QingNiaoHuaGuangFanWeiTi-2.ttf",
}


def human(n):
    if n < 1024:
        return "%d B" % n
    if n < 1024 * 1024:
        return "%.1f KB" % (n / 1024.0)
    return "%.2f MB" % (n / 1024.0 / 1024.0)


def convert(src, dst, force=False):
    """返回 (原大小, 新大小, 耗时秒) 或 None 表示跳过"""
    if os.path.exists(dst) and not force:
        return None
    t0 = time.time()
    font = TTFont(src, recalcBBoxes=False, recalcTimestamp=False)
    font.flavor = "woff"
    font.save(dst)
    font.close()
    return os.path.getsize(src), os.path.getsize(dst), time.time() - t0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fonts-dir", default="fonts")
    ap.add_argument("--force", action="store_true", help="已存在 .woff 也重新生成")
    ap.add_argument("--update-manifest", action="store_true", help="把 fonts.json 的 file/path/size 同步到 .woff")
    args = ap.parse_args()

    manifest_path = os.path.join(args.fonts_dir, "fonts.json")
    if not os.path.exists(manifest_path):
        sys.exit("找不到 %s" % manifest_path)

    with open(manifest_path, encoding="utf-8") as f:
        manifest = json.load(f)

    fonts = manifest.get("fonts") or []
    if not fonts:
        sys.exit("fonts.json 里没有字体条目")

    total_src = total_dst = 0
    done, skipped, failed = [], [], []

    for entry in fonts:
        src = os.path.join(args.fonts_dir, entry["file"])
        if not os.path.exists(src):
            failed.append((entry["name"], "文件不存在：%s" % entry["file"]))
            continue
        if entry["file"] in KEEP_TTF:
            skipped.append(entry["name"] + "（源表结构异常，保留 TTF）")
            continue
        base, _ = os.path.splitext(entry["file"])
        dst_name = base + ".woff"
        dst = os.path.join(args.fonts_dir, dst_name)

        try:
            r = convert(src, dst, args.force)
        except (TTLibError, Exception) as e:  # noqa: BLE001
            failed.append((entry["name"], str(e)[:120]))
            continue

        if r is None:
            skipped.append(entry["name"])
            if args.update_manifest:
                entry["file"] = dst_name
                entry["path"] = "./%s/%s" % (args.fonts_dir, dst_name)
                entry["size"] = os.path.getsize(dst)
                entry.setdefault("format", "woff")
            continue

        s, d, sec = r
        total_src += s
        total_dst += d
        done.append((entry["name"], s, d, sec))
        print("  %-24s %8s -> %8s  (%4.1f%%)  %.1fs" % (
            entry["name"], human(s), human(d), 100 - d * 100.0 / s, sec))

        if args.update_manifest:
            entry["file"] = dst_name
            entry["path"] = "./%s/%s" % (args.fonts_dir, dst_name)
            entry["size"] = d
            entry.setdefault("format", "woff")

    print()
    print("转换 %d 个，跳过 %d 个，失败 %d 个" % (len(done), len(skipped), len(failed)))
    if done:
        print("合计 %s -> %s（减少 %.1f%%）" % (
            human(total_src), human(total_dst),
            100 - total_dst * 100.0 / total_src if total_src else 0))
    for name, err in failed:
        print("  [失败] %s：%s" % (name, err))

    if args.update_manifest:
        with open(manifest_path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print("已更新 %s" % manifest_path)

    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
