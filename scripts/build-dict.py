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
import unicodedata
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


# 拼音注音里混着几种「长得像拉丁字母」的字符：ɡ(U+0261)、ü 的各种声调形式、
# 以及组合附加符号。拼音反查只要无声调的主音节，所以先统一替换再去掉组合符号。
_PINYIN_MAP = {
    "\u0261": "g",          # ɡ 拉丁小写 g 的书写变体
    "\u00fc": "v", "\u01d6": "v", "\u01d8": "v", "\u01da": "v", "\u01dc": "v",
    "\u00ea": "e", "\u00e9": "e", "\u00e8": "e", "\u0113": "e", "\u011b": "e",
    "\u0144": "n", "\u01f9": "n",
    "\u3000": " ",
}


def syllable(raw):
    """把一个带声调的注音压成无声调、可键入的字母串：chánɡ -> chang"""
    s = raw.strip().lower()
    for k, v in _PINYIN_MAP.items():
        s = s.replace(k, v)
    s = unicodedata.normalize("NFD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[^a-z]", "", s)
    return s


def main():
    rows = load(SRC)
    shards = defaultdict(dict)
    alias = {}
    pinyin_index = defaultdict(list)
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
        # 拼音反查索引：一个字可能有多个读音，每个读音都挂上这个字
        for reading in re.split(r"[,，;；/、\s]+", pinyin):
            syl = syllable(reading)
            if 1 <= len(syl) <= 8:
                pinyin_index[syl].append(cp)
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

    # 拼音索引：{"xin": "伈心芯莘锌…"}，按音节排序，方便前端做前缀匹配
    pinyin_path = os.path.join(OUT_DIR, "pinyin.json")
    pinyin_payload = json.dumps(
        {k: "".join(chr(c) for c in sorted(set(v))) for k, v in sorted(pinyin_index.items())},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    with open(pinyin_path, "wb") as fp:
        fp.write(pinyin_payload)

    print("条目 %d 个，分片 %d 个，繁简别名 %d 条，拼音音节 %d 个，合计 %.1f MB"
          % (kept, len(shards), len(alias), len(pinyin_index),
             (total + len(payload) + len(pinyin_payload)) / 1048576))
    print("拼音索引 %.1f KB" % (len(pinyin_payload) / 1024))


if __name__ == "__main__":
    main()
