/**
 * 候选字索引：把 7,000 多个常用字按某个字族渲染成 32×32 向量，供「认字」用
 *
 * 截图查字和字体侦探都要认字：
 *   - 截图查字是一路查下去，一次建好反复用；
 *   - 字体侦探只在人不想手打那个字时按一下「帮我认」。
 * 两边吃的是同一份东西，索引也共用同一份 IndexedDB 缓存，所以抽到这里，
 * 免得各建一套、各占几十 MB 内存。
 *
 * 一个字族的索引约 30 MB（7579 × 1024 个 float32），所以内存里只留最近用过的一份。
 */

import { buildGlyphIndex } from '../font/glyph-ocr.js';
import { createCanvasRenderer } from '../font/font-decode.js';
import { gb2312Chars, gb2312Symbols } from '../core/gb2312.js';
import { idbGet, idbSet } from '../core/fp-store.js';

const ASCII = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,;:!?()[]{}<>+-*/%&@#\'"\\|~';

/**
 * 常用四档字族。截图是细宋体就别拿雅黑去比：
 * 同一个「排」，雅黑参考认成「绯」0.56，宋体参考 0.91 认对。
 */
export const FAMILIES = [
  { label: '黑体', family: 'Microsoft YaHei, PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, sans-serif' },
  { label: '宋体', family: 'SimSun, STSong, Songti SC, serif' },
  { label: '楷体', family: 'KaiTi, STKaiti, Kaiti SC, serif' },
  { label: '仿宋', family: 'FangSong, STFangsong, serif' }
];

export function familyLabel(value) {
  const hit = FAMILIES.find((f) => f.family === value.trim());
  if (hit) return hit.label;
  const first = value.split(',')[0].trim();
  return first || '无衬线';
}

/** 候选池：GB2312 一二级 + 符号区 + ASCII */
export function poolChars() {
  const set = new Set();
  for (const c of gb2312Chars(1)) set.add(c);
  for (const c of gb2312Chars(2)) set.add(c);
  for (const c of gb2312Symbols()) set.add(c);
  for (const c of ASCII) set.add(c);
  return [...set];
}

let current = { key: '', index: null };
const pending = new Map();

/**
 * 取某个字族的候选索引：内存 → IndexedDB → 现建。
 * @param {string} family CSS font-family
 * @param {object} [opts]
 * @param {(done:number,total:number)=>void} [opts.onProgress]
 */
export function getCharIndex(family, opts = {}) {
  const fam = family || 'sans-serif';
  const key = `ocr|v1|${fam}`;
  if (current.key === key && current.index) return Promise.resolve(current.index);
  if (pending.has(key)) return pending.get(key);

  const task = load(fam, key, opts).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

async function load(fam, key, opts) {
  const cached = await idbGet(key);
  if (cached && cached.chars && cached.count) {
    current = { key, index: cached };
    return cached;
  }

  const chars = poolChars();
  if (!chars.length) throw new Error('当前浏览器拿不到 GBK 解码表，候选池建不起来');

  const render = createCanvasRenderer({ family: fam });
  const index = await buildGlyphIndex(chars, render, {
    onProgress: opts.onProgress,
    onYield: () => new Promise((r) => setTimeout(r, 0))
  });
  current = { key, index };
  idbSet(key, index);
  return index;
}

/** 用过的索引从内存里放掉（换字族前没必要，留着下次秒开） */
export function dropCharIndex() {
  current = { key: '', index: null };
}