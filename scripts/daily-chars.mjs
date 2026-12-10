#!/usr/bin/env node
/**
 * 每日十字：从「指定字体」里抽 N 个有轮廓的汉字，写进 data/daily/。
 *
 * 由 .github/workflows/daily-chars.yml 每天调一次；产物 commit 到 main，
 * 触发 Pages 发布，查看器顶部的「今日十字」读 data/daily/latest.json 显示。
 *
 * 三条设计取舍：
 *   1. 按日期播种。同一天重复跑（手动触发、失败重试）拿到同一批字，
 *      否则一天 commit 好几次，站点上的十个字会来回跳。
 *   2. 只取「画得出来」的字。cmap 里有映射但 glyf 里是空壳的字，抽出来是空白格。
 *   3. 零依赖。CI 只装 Node，不跑 npm install；WOFF 解压用自带的 zlib。
 *
 * 用法：
 *   node scripts/daily-chars.mjs                 # 北京时间今天
 *   node scripts/daily-chars.mjs --date 2026-12-10
 *   node scripts/daily-chars.mjs --count 12 --font 汉仪篆书繁.woff
 *
 * 环境变量 DAILY_WEBHOOK 有值时会顺手推一条通知（飞书 / 钉钉 / Bark / 通用 JSON）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { gb2312Chars } from '../src/js/core/gb2312.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAILY_DIR = path.join(ROOT, 'data', 'daily');
const CONFIG_PATH = path.join(DAILY_DIR, 'config.json');

/* ---------------------------------------------------------------- 参数 */

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    out[key] = argv[i + 1];
  }
  return out;
}

const args = parseArgs(process.argv);

/** 北京时间（UTC+8）的 YYYY-MM-DD；GitHub 的 runner 是 UTC，不能直接用本地时间 */
function todayInCST() {
  return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
}

const date = /^\d{4}-\d{2}-\d{2}$/.test(args.date || '') ? args.date : todayInCST();

const config = fs.existsSync(CONFIG_PATH)
  ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  : {};

const fontRef = args.font || config.font || '方正小篆体.woff';
const count = Math.max(1, Math.min(60, Number(args.count || config.count || 10)));

/* ------------------------------------------------------------ 字体加载 */

/**
 * 字体的取法：config.fontPath 优先（本地相对路径或 http），
 * 否则按 fonts.json 里的 file / name 找条目，本地 fonts/ 有就直接读，
 * 没有就去清单里的 path（CDN）拿——仓库本身不存字体二进制。
 */
async function loadFontBytes() {
  if (config.fontPath) {
    if (/^https?:/i.test(config.fontPath)) {
      const r = await fetch(config.fontPath);
      if (!r.ok) throw new Error(`下载失败 ${r.status}: ${config.fontPath}`);
      return { bytes: new Uint8Array(await r.arrayBuffer()), name: config.fontPath };
    }
    const local = path.join(ROOT, config.fontPath);
    return { bytes: new Uint8Array(fs.readFileSync(local)), name: path.basename(local) };
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'fonts', 'fonts.json'), 'utf8'));
  const entry = (manifest.fonts || []).find((f) => f.file === fontRef || f.name === fontRef);
  if (!entry) {
    throw new Error(`fonts/fonts.json 里找不到「${fontRef}」，可用 file 名或中文名`);
  }

  const local = path.join(ROOT, 'fonts', entry.file);
  if (fs.existsSync(local)) {
    return { bytes: new Uint8Array(fs.readFileSync(local)), name: entry.name, entry, from: '本地' };
  }
  if (!entry.path) throw new Error(`「${entry.name}」既没有本地文件，也没有 path`);
  const r = await fetch(entry.path);
  if (!r.ok) throw new Error(`下载失败 ${r.status}: ${entry.path}`);
  return { bytes: new Uint8Array(await r.arrayBuffer()), name: entry.name, entry, from: 'CDN' };
}

/* -------------------------------------------------------- sfnt / woff */

const tagAt = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/**
 * 把字体拆成「表名 → Buffer」。ttf / otf 直接读偏移表；
 * WOFF 需要逐表解压（compLength === origLength 的表是原样存的，不能解）。
 */
function readTables(bytes) {
  const sig = tagAt(bytes, 0);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map();

  if (sig === 'wOFF') {
    const n = dv.getUint16(12);
    for (let i = 0; i < n; i++) {
      const o = 44 + i * 20;
      const tag = tagAt(bytes, o);
      const off = dv.getUint32(o + 4);
      const comp = dv.getUint32(o + 8);
      const orig = dv.getUint32(o + 12);
      const raw = bytes.subarray(off, off + comp);
      out.set(tag, comp === orig ? Buffer.from(raw) : zlib.inflateSync(raw));
    }
    return out;
  }

  if (sig === 'wOF2') throw new Error('WOFF2 要 brotli，这个脚本不处理，请换 ttf / otf / woff');
  if (sig === 'ttcf') throw new Error('这是 .ttc 字体集合，请先指定拆好的单个 ttf / otf');

  const n = dv.getUint16(4);
  if (!n) throw new Error(`不认识的字头「${sig}」`);
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    const tag = tagAt(bytes, o);
    const off = dv.getUint32(o + 8);
    const len = dv.getUint32(o + 12);
    if (off + len > bytes.byteLength) throw new Error(`表 ${tag} 越界，文件可能不完整`);
    out.set(tag, Buffer.from(bytes.subarray(off, off + len)));
  }
  return out;
}

/* ----------------------------------------------------------------- cmap */

/** 读 cmap，返回 Map<码点, 字形号>。format 4 与 12 都认，多个子表并起来用 */
function parseCmap(cmap) {
  const dv = new DataView(cmap.buffer, cmap.byteOffset, cmap.byteLength);
  const subs = [];
  const numSub = dv.getUint16(2);
  for (let i = 0; i < numSub; i++) {
    const o = 4 + i * 8;
    const pid = dv.getUint16(o);
    const eid = dv.getUint16(o + 2);
    const off = dv.getUint32(o + 4);
    if (off + 2 > cmap.length) continue;
    subs.push({ pid, eid, off, fmt: dv.getUint16(off) });
  }
  // 优先窗口：Windows Unicode 全量 → Windows BMP → 任何 platform 0
  const rank = (s) =>
    s.fmt === 12 && s.pid === 3 && s.eid === 10 ? 0
      : s.fmt === 4 && s.pid === 3 && s.eid === 1 ? 1
        : s.pid === 0 ? 2 : 3;
  subs.sort((a, b) => rank(a) - rank(b));

  const map = new Map();
  for (const s of subs) {
    if (s.fmt === 4) parseFormat4(dv, s.off, cmap.length, map);
    else if (s.fmt === 12) parseFormat12(dv, s.off, cmap.length, map);
  }
  return map;
}

function parseFormat4(dv, off, len, map) {
  const segX2 = dv.getUint16(off + 6);
  const seg = segX2 / 2;
  const endO = off + 14;
  const startO = endO + segX2 + 2;
  const deltaO = startO + segX2;
  const rangeO = deltaO + segX2;

  for (let i = 0; i < seg; i++) {
    const end = dv.getUint16(endO + i * 2);
    const start = dv.getUint16(startO + i * 2);
    const delta = dv.getInt16(deltaO + i * 2);
    const ro = dv.getUint16(rangeO + i * 2);
    if (start === 0xffff) continue;
    for (let c = start; c <= end; c++) {
      let gid;
      if (ro === 0) {
        gid = (c + delta) & 0xffff;
      } else {
        const p = rangeO + i * 2 + ro + (c - start) * 2;
        if (p + 2 > len) continue;
        gid = dv.getUint16(p);
        if (gid) gid = (gid + delta) & 0xffff;
      }
      if (gid && !map.has(c)) map.set(c, gid);
    }
  }
}

function parseFormat12(dv, off, len, map) {
  const nGroups = dv.getUint32(off + 12);
  for (let g = 0; g < nGroups; g++) {
    const o = off + 16 + g * 12;
    if (o + 12 > len) break;
    const startC = dv.getUint32(o);
    const endC = dv.getUint32(o + 4);
    const startG = dv.getUint32(o + 8);
    for (let c = startC; c <= endC; c++) {
      if (!map.has(c)) map.set(c, startG + (c - startC));
    }
  }
}

/* --------------------------------------------------------------- 轮廓 */

/**
 * 返回「这个字形有没有轮廓」的判定函数；CFF 字体（没有 glyf/loca）返回 null，
 * 那种情况下就只按 cmap 取字。
 *
 * loca 里相邻两项相等 = 这张字形在 glyf 里没有数据 = 空白格。
 */
function contourFilter(tables) {
  const head = tables.get('head');
  const maxp = tables.get('maxp');
  const loca = tables.get('loca');
  const glyf = tables.get('glyf');
  if (!head || !maxp || !loca || !glyf || head.length < 52) return null;

  const numGlyphs = maxp.readUInt16BE(4);
  const longFormat = head.readInt16BE(50) === 1;
  const offsetOf = (gid) =>
    longFormat ? loca.readUInt32BE(gid * 4) : loca.readUInt16BE(gid * 2) * 2;

  return (gid) => {
    if (gid <= 0 || gid >= numGlyphs || gid * 2 >= loca.length) return false;
    return offsetOf(gid + 1) > offsetOf(gid);
  };
}

/* --------------------------------------------------------------- 抽字 */

/** mulberry32：小、够匀，不引依赖 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickRandom(list, n, rnd) {
  const pool = list.slice();
  const out = [];
  const take = Math.min(n, pool.length);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rnd() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
    out.push(pool[i]);
  }
  return out;
}

/* --------------------------------------------------------------- 推送 */

/** 配置了 DAILY_WEBHOOK 就推一条；失败只警告，不影响已经写好的数据 */
async function notify(payload) {
  const url = process.env.DAILY_WEBHOOK;
  if (!url) return;

  const text = `【每日十字】${payload.date} · ${payload.fontName}\n${payload.text}\n` +
    'https://github.cary.fun/tools/viewer.html';

  let body;
  if (/feishu|larksuite|open\.lark/i.test(url)) body = { msg_type: 'text', content: { text } };
  else if (/dingtalk/i.test(url)) body = { msgtype: 'text', text: { content: text } };
  else if (/day\.app/i.test(url)) body = { title: '每日十字', body: text };
  else body = { ...payload, text };

  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    console.log(r.ok ? '  已推送通知' : `  通知返回 ${r.status}（数据已写入，不影响）`);
  } catch (e) {
    console.warn(`  通知失败：${e.message}（数据已写入，不影响）`);
  }
}

/* --------------------------------------------------------------- 主流程 */

async function run() {
  const { bytes, name: fontName, entry, from } = await loadFontBytes();
  console.log(`字体：${fontName}${from ? `（${from}）` : ''}   ${bytes.length} 字节`);

  const tables = readTables(bytes);
  const cmap = tables.get('cmap');
  if (!cmap) throw new Error('这个字体没有 cmap 表，取不到字符');

  const cps = parseCmap(cmap);
  const hasContour = contourFilter(tables);
  console.log(`cmap 码点：${cps.size}   轮廓判定：${hasContour ? '逐字形' : 'CFF，跳过'}`);

  // 取值范围：默认只取 CJK 统一表意文字的基本区，扩展 A 可选（大多数字体没有）
  const ranges = [[0x4e00, 0x9fff]];
  if (config.includeExtA) ranges.push([0x3400, 0x4dbf]);

  // 字池：默认收缩到 GB2312 一级（3755 个常用字）。全量随机的话，
  // 十个字里常有一半是葶菝籼这种生僻字，看不出字形设计的门道。
  // pool 可填 gb2312-1 / gb2312 / all。
  const poolMode = args.pool || config.pool || 'gb2312-1';
  const commonSet = (() => {
    if (poolMode === 'all') return null;
    const chars = poolMode === 'gb2312' ? gb2312Chars() : gb2312Chars(1);
    return chars.length ? new Set(chars) : null;
  })();

  const exclude = new Set(Array.from(config.exclude || ''));

  /** 按「范围 + 排除 + 常用字 + 有轮廓」四条筛一遍，返回排好序的码点 */
  const collect = (useCommon) => {
    const out = [];
    for (const [cp, gid] of cps) {
      if (!ranges.some(([a, b]) => cp >= a && cp <= b)) continue;
      const ch = String.fromCodePoint(cp);
      if (exclude.has(ch)) continue;
      if (useCommon && !useCommon.has(ch)) continue;
      if (hasContour && !hasContour(gid)) continue;
      out.push(cp);
    }
    return out.sort((a, b) => a - b);
  };

  let hanzi = collect(commonSet);

  // 常用字过滤后不够取，就退回全量汉字，宁可生僻也别抽不出字
  if (commonSet && hanzi.length < count * 2) {
    console.warn(`常用字池只剩 ${hanzi.length} 个，退回全部汉字`);
    hanzi = collect(null);
  }

  if (hanzi.length < count) {
    throw new Error(`可用汉字只有 ${hanzi.length} 个，不够取 ${count} 个`);
  }

  const rnd = mulberry32(hashStr(`${date}|${fontRef}|${entry ? entry.file : ''}`));
  const picked = pickRandom(hanzi, count, rnd);

  const payload = {
    date,
    font: entry ? entry.file : fontRef,
    fontName,
    count: picked.length,
    chars: picked.map((cp) => String.fromCodePoint(cp)),
    codepoints: picked.map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`),
    text: picked.map((cp) => String.fromCodePoint(cp)).join(''),
    pool: hanzi.length,
    generatedAt: new Date().toISOString(),
  };

  fs.mkdirSync(DAILY_DIR, { recursive: true });
  const json = JSON.stringify(payload, null, 2) + '\n';
  fs.writeFileSync(path.join(DAILY_DIR, `${date}.json`), json);
  fs.writeFileSync(path.join(DAILY_DIR, 'latest.json'), json);

  console.log(`${date}  ${payload.text}`);
  console.log(`已写入 data/daily/${date}.json 与 latest.json（候选池 ${hanzi.length} 字）`);

  await notify(payload);
}

run().catch((e) => {
  console.error(`✗ ${e && e.message ? e.message : e}`);
  process.exit(1);
});