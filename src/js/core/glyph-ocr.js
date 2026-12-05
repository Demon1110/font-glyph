/**
 * 单格比对：一张字形格子 vs 一批候选字符
 *
 * 反混淆做的是「整个字体的每个码点各找一次候选」，这里换成一格图找候选，
 * 其余逻辑完全一样，所以直接复用 font-decode-match 的三档收窄：
 * 墨量二分 → 8×8 分块余弦留 96 个 → 32×32 全维余弦定名次。
 *
 * 索引建一次就能反复查（截图查字会连着查好几张），buildGlyphIndex 的产物可以存 IndexedDB。
 */

import {
  describeGrid, coarseOfGrid, DIM, CDIM, FEAT, KEEP, ALPHA, OUT
} from './font-decode-match.js';

/**
 * 建候选索引。
 * @param {string[]} chars 候选字符
 * @param {(ch:string)=>(Uint8Array|null)} renderChar 字符 → 32×32 格子
 * @param {object} [opts]
 * @param {(done:number,total:number)=>void} [opts.onProgress]
 * @param {()=>Promise<void>} [opts.onYield] 每 256 个让出一次事件循环
 */
export async function buildGlyphIndex(chars, renderChar, opts = {}) {
  const n = chars.length;
  const vec = new Float32Array(n * DIM);
  const feat = new Float32Array(n * FEAT);
  const coarse = new Float32Array(n * CDIM);
  const norm = new Float32Array(n);
  const alive = new Uint8Array(n);
  const step = Math.max(1, Math.floor(n / 50));

  for (let i = 0; i < n; i++) {
    const grid = renderChar(chars[i]);
    if (grid && describeGrid(grid, vec, i * DIM, feat, i * FEAT)) {
      norm[i] = coarseOfGrid(grid, coarse, i * CDIM);
      alive[i] = 1;
    }
    if (opts.onProgress && (i % step === 0 || i === n - 1)) opts.onProgress(i + 1, n);
    if (opts.onYield && (i & 255) === 255) await opts.onYield();
  }

  // 按墨量排序，查询时二分成窗口
  const order = [];
  for (let i = 0; i < n; i++) if (alive[i]) order.push(i);
  order.sort((a, b) => feat[a * FEAT] - feat[b * FEAT]);
  const inks = new Float32Array(order.length);
  for (let i = 0; i < order.length; i++) inks[i] = feat[order[i] * FEAT];

  return { chars, vec, feat, coarse, norm, order, inks, count: order.length };
}

function binLo(index, v) {
  let lo = 0; let hi = index.order.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (index.inks[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * 查一格。
 * @param {Uint8Array} grid 32×32
 * @param {object} index buildGlyphIndex 的产物
 * @param {object} [opts]
 * @param {number} [opts.top] 返回前几名，默认 12
 * @returns {Array<{char:string, score:number}>} 分数降序
 */
export function matchGlyphGrid(grid, index, opts = {}) {
  const top = opts.top || 12;
  const gVec = new Float32Array(DIM);
  const gFeat = new Float32Array(FEAT);
  const gCoarse = new Float32Array(CDIM);
  if (!describeGrid(grid, gVec, 0, gFeat, 0)) return [];

  // 空白兜底：整张图几乎没墨（比如框选到了空白），别硬给答案
  let ink = 0;
  for (let i = 0; i < OUT * OUT; i++) if (grid[i] > ALPHA) ink++;
  if (!ink) return [];

  const gNorm = coarseOfGrid(grid, gCoarse, 0);
  const lo = binLo(index, gFeat[0] * 0.55);
  const hi = binLo(index, gFeat[0] * 1.8 + 0.04);

  const keep = new Int32Array(KEEP);
  const keepD = new Float32Array(KEEP);
  let n = 0;
  for (let oi = lo; oi < hi; oi++) {
    const ci = index.order[oi];
    let dot = 0;
    const off = ci * CDIM;
    for (let k = 0; k < CDIM; k++) dot += gCoarse[k] * index.coarse[off + k];
    const d = -(dot / (gNorm * index.norm[ci]));
    if (n < KEEP) {
      let j = n++;
      while (j > 0 && keepD[j - 1] > d) { keepD[j] = keepD[j - 1]; keep[j] = keep[j - 1]; j--; }
      keepD[j] = d;
      keep[j] = ci;
    } else if (d < keepD[KEEP - 1]) {
      let j = KEEP - 1;
      while (j > 0 && keepD[j - 1] > d) { keepD[j] = keepD[j - 1]; keep[j] = keep[j - 1]; j--; }
      keepD[j] = d;
      keep[j] = ci;
    }
  }

  const out = [];
  for (let j = 0; j < n; j++) {
    const ci = keep[j];
    let s = 0;
    const off = ci * DIM;
    for (let k = 0; k < DIM; k++) s += gVec[k] * index.vec[off + k];
    out.push({ char: index.chars[ci], score: Math.round(s * 1000) / 1000 });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, top);
}