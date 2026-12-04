#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成「字模字典」分片数据。

数据源：chinese-xinhua (MIT) 的 data/word.json
        https://github.com/pwxcoo/chinese-xinhua

输出：data/dict/<高字节>.json，每个文件装 256 个码点的条目
      形如 60.json = U+6000 ~ U+60FF

为什么分片：单字查看只需要一个 256 字的小文件（几十 KB），
比一次拉两三兆的全量字典省得多，还能按需缓存。

用法：
    python tools/build-dict.py [word.json 路径或 URL]
"""
import json
import os
import re
import sys
import urllib.request
from collections import defaultdict

SRC = sys.argv[1] if len(sys.argv) > 1 else "https://raw.githubusercontent.com/pwxcoo/chinese-xinhua/master/data/word.json"
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "dict")


def load(src):
    if re.match(r"^https?://", src):
        print("下载", src)
        with urllib.request.urlopen(src, timeout=600) as resp:
            return json.loads(resp.read().decode("utf-8"))
    with open(src, encoding="utf-8") as fp:
        return json.load(fp)


def clean(text):
    """原文是网页抓下来的，空格和换行都很乱，这里压成「段落之间一个空行」"""
    if not text:
        return ""
    text = text.replace("\u3000", " ").replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"\n{2,}", "\n\n", text)
    return text.strip()


def drop_title(text, word):
    """释义第一段常常就是字本身（网页上的标题行），去掉免得重复"""
    if not text:
        return text
    parts = text.split("\n\n")
    if parts and parts[0].strip() in (word, word + "字"):
        parts = parts[1:]
    return "\n\n".join(parts).strip()


def main():
    rows = load(SRC)
    shards = defaultdict(dict)
    alias = {}
    kept = 0

    for item in rows:
        word = (item.get("word") or "").strip()
        if len(word) != 1:
            continue
        cp = ord(word)
        if cp < 0x80:            # 拉丁字母之类交给字体本身，不占字典体积
            continue
        entry = {}
        pinyin = (item.get("pinyin") or "").strip()
        radical = (item.get("radicals") or "").strip()
        strokes = (item.get("strokes") or "").strip()
        oldword = (item.get("oldword") or "").strip()
        explanation = drop_title(clean(item.get("explanation") or ""), word)
        if pinyin:
            entry["p"] = pinyin
        if radical:
            entry["r"] = radical
        if strokes:
            entry["s"] = strokes
        if oldword and oldword != word:
            entry["o"] = oldword
        if explanation:
            entry["e"] = explanation
        if not entry:
            continue
        key = "%04X" % cp
        shards["%02x" % (cp >> 8)][key] = entry
        kept += 1
        # 繁体/异体字在《新华字典》里没有独立条目，记个别名指回正字
        if len(oldword) == 1 and oldword != word:
            alias["%04X" % ord(oldword)] = key

    os.makedirs(OUT_DIR, exist_ok=True)
    for name in os.listdir(OUT_DIR):
        if name.endswith(".json"):
            os.remove(os.path.join(OUT_DIR, name))

    total = 0
    for hi, data in sorted(shards.items()):
        path = os.path.join(OUT_DIR, hi + ".json")
        payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        with open(path, "wb") as fp:
            fp.write(payload)
        total += len(payload)

    alias_path = os.path.join(OUT_DIR, "alias.json")
    payload = json.dumps(alias, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with open(alias_path, "wb") as fp:
        fp.write(payload)

    print("条目 %d 个，分片 %d 个，繁简别名 %d 条，合计 %.1f MB"
          % (kept, len(shards), len(alias), (total + len(payload)) / 1048576))


if __name__ == "__main__":
    main()
