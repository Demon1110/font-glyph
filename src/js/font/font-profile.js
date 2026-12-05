/**
 * 字体画像：DNA 指纹 + 风格度量
 *
 * 两件事，输入都是「opentype 字体 + 一批样字」，输出都是纯数据，不碰 DOM：
 *
 *   1. DNA 指纹 —— 每字光栅成 32×32，降采样到 16×16 去均值单位化成 256 维向量。
 *      两款字体在同一个字上做余弦，取平均就是相似度。同源字体（雅黑 6.21 与雅黑的
 *      某个裁剪版）通常 0.90 以上，同风格不同厂商（雅黑 vs 苹方）0.65 上下，
 *      楷书对小篆基本落在 0.2 以下——档位分得开，才敢拿它当「认字体」的依据。
 *
 *   2. 风格度量 —— 六个能解释清楚的数：笔画粗细、墨量密度、横竖反差、方直度、
 *      字面率、重心高度。全部归一到 0–100 便于画雷达，也附原始值随时能核对。
 *
 * 注意：光栅化会把字形缩放到填满 32×32，所以绝对尺寸（字面率、重心）不能从格子里读，
 * 得从 glyph.getBoundingBox() 按 em 单位另算。
 */

import { OUT } from './font-decode-match.js';
import { rasterizeGlyph } from './rasterize.js';

/** 样字：覆盖笔画疏密、横竖撇捺、封闭与开放结构，48 个足够拉开区别 */
export const SAMPLE_CHARS = (
  '永国一二三十人口日月山川木水火土手心中大小上下天地' +
  '方正和你有来不曾高间开向知明理成家国民生发新体法'
).split('');

export const DNA = 16;              // 指纹边长
export const DDIM = DNA * DNA;      // 指纹维度
export const MIN_CHARS = 8;         // 少于这么多样字就不下结论

/** 32×32 → 16×16，四个格子求均值 */
function shrink32(grid) {
  const out = new Uint8Array(DDIM);
  for (let y = 0; y < DNA; y++) {
    for (let x = 0; x < DNA; x++) {
      const i = (y * 2) * OUT + x * 2;
      out[y * DNA + x] = (grid[i] + grid[i + 1] + grid[i + OUT] + grid[i + OUT + 1] + 2) >> 2;
    }
  }
  return out;
}

/** 16×16 灰度 → 去均值单位化向量（写进 vec 的 off 处），全平返回 false */
function normalize16(g, vec, off) {
  let sum = 0;
  for (let i = 0; i < DDIM; i++) sum += g[i];
  const mean = sum / DDIM;
  let norm = 0;
  for (let i = 0; i < DDIM; i++) {
    const v = g[i] - mean;
    vec[off + i] = v;
    norm += v * v;
  }
  norm = Math.sqrt(norm);
  if (norm < 1e-6) return false;
  for (let i = 0; i < DDIM; i++) vec[off + i] /= norm;
  return true;
}

/**
 * 算一款字体的 DNA。
 * @param {object} font opentype 字体
 * @param {object} [opts]
 * @param {string[]} [opts.chars] 样字，默认 SAMPLE_CHARS
 * @param {Function} [opts.rasterize] 字形 → 32×32 格子，默认纯 JS 轮廓填充
 * @returns {{label:string, keys:string[], vec:Float32Array, ink:Float32Array, upm:number}}
 */
export function fontDNA(font, opts = {}) {
  const chars = opts.chars || SAMPLE_CHARS;
  const rasterize = opts.rasterize || ((glyph, upm) => rasterizeGlyph(glyph, upm));
  const upm = font.unitsPerEm || 1000;
  const cmap = (font.tables.cmap && font.tables.cmap.glyphIndexMap) || {};

  const keys = [];
  const vecs = [];
  const inks = [];
  const seen = new Set();

  for (const ch of chars) {
    if (seen.has(ch)) continue;
    seen.add(ch);
    const gid = cmap[ch.codePointAt(0)];
    if (gid == null) continue;
    const glyph = font.glyphs.get(gid);
    const grid = glyph ? rasterize(glyph, upm) : null;
    if (!grid) continue;
    let ink = 0;
    for (let i = 0; i < OUT * OUT; i++) if (grid[i] > 40) ink++;
    if (ink < 6) continue;                     // 空格子 / 只有一点墨，没有指纹价值
    const v = new Float32Array(DDIM);
    if (!normalize16(shrink32(grid), v, 0)) continue;
    keys.push(ch);
    vecs.push(v);
    inks.push(ink / (OUT * OUT));
  }

  const vec = new Float32Array(keys.length * DDIM);
  vecs.forEach((v, i) => vec.set(v, i * DDIM));
  return { label: font.names && (font.names.fullName && (font.names.fullName.zh || font.names.fullName.en)) || '', keys, vec, ink: Float32Array.from(inks), upm };
}

/** 两款字体在一个字上的相似度（-1..1，实测基本落在 0..1） */
export function charScore(a, aOff, b, bOff) {
  let s = 0;
  for (let i = 0; i < DDIM; i++) s += a[aOff + i] * b[bOff + i];
  return s;
}

/**
 * 比两份 DNA。
 * @returns {{score:number, used:number, worst:Array<{char:string,score:number}>, byChar:Array}}
 */
export function dnaScore(a, b) {
  const idxB = new Map(b.keys.map((k, i) => [k, i]));
  const byChar = [];
  for (let i = 0; i < a.keys.length; i++) {
    const j = idxB.get(a.keys[i]);
    if (j == null) continue;
    const s = charScore(a.vec, i * DDIM, b.vec, j * DDIM);
    byChar.push({ char: a.keys[i], score: Math.round(s * 1000) / 1000 });
  }
  if (!byChar.length) return { score: 0, used: 0, worst: [], byChar };
  // 去掉最低的 1/8 再平均：个别字（多音字的异体写法）会拉低整体，不该代表字体血缘
  const sorted = byChar.slice().sort((x, y) => x.score - y.score);
  const cut = Math.floor(sorted.length / 8);
  const kept = sorted.slice(cut);
  const score = kept.reduce((s, x) => s + x.score, 0) / kept.length;
  return {
    score: Math.round(score * 1000) / 1000,
    used: byChar.length,
    worst: sorted.slice(0, 3),
    byChar: byChar.sort((x, y) => x.score - y.score)
  };
}

/**
 * 相似度落在哪一档，给结论用的。
 * 档位是实测标出来的：同一款=0.99，雅黑×黑体=0.87，雅黑×等线=0.82，黑体×等线=0.87，
 * 楷体×任何黑体≈0.34，小篆×黑体≈0.19。所以 0.86 以上才敢说「同骨架」，
 * 0.5 以下基本可以排除。
 */
export function dnaVerdict(score) {
  if (score >= 0.94) return { tag: '几乎同一款', note: '同一字形的不同裁剪 / 不同版本' };
  if (score >= 0.86) return { tag: '同骨架高度相似', note: '同一风格体系，可能同源或互为竞品' };
  if (score >= 0.7) return { tag: '风格接近', note: '骨架相仿，笔形处理不同' };
  if (score >= 0.45) return { tag: '勉强相关', note: '风格取向相近，未必同源' };
  return { tag: '不像', note: '基本可以排除是同款' };
}

/* ---------- 风格度量 ---------- */

const ALPHA = 40;

/** 一行 / 一列里连续墨迹的长度，用来估笔画宽度 */
function runWidths(grid, vertical) {
  const runs = [];
  for (let i = 0; i < OUT; i++) {
    let run = 0;
    for (let j = 0; j < OUT; j++) {
      const v = vertical ? grid[j * OUT + i] : grid[i * OUT + j];
      if (v > ALPHA) run++;
      else if (run) { runs.push(run); run = 0; }
    }
    if (run) runs.push(run);
  }
  return runs;
}

function mean(arr) {
  return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
}

/** 轮廓里直线段与曲线段的长度占比（方直度） */
function straightRatio(glyph, upm) {
  let st = 0;
  let cu = 0;
  let path;
  try { path = glyph.getPath(0, 0, upm || 1000); } catch (e) { return null; }
  let px = 0; let py = 0;
  for (const c of (path && path.commands) || []) {
    if (c.type === 'M') { px = c.x; py = c.y; }
    else if (c.type === 'L') {
      st += Math.hypot(c.x - px, c.y - py); px = c.x; py = c.y;
    } else if (c.type === 'Q' || c.type === 'C') {
      const ex = c.x; const ey = c.y;
      // 控制多边形长度是曲线长度的上界，比例用够了，不必真求积分
      cu += c.type === 'Q'
        ? Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(ex - c.x1, ey - c.y1)
        : Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(c.x2 - c.x1, c.y2 - c.y1) + Math.hypot(ex - c.x2, ey - c.y2);
      px = ex; py = ey;
    } else if (c.type === 'Z') { /* 闭合段不计 */ }
  }
  return st + cu > 0 ? st / (st + cu) : null;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const pct = (v, lo, hi) => Math.round(clamp01((v - lo) / (hi - lo)) * 100);

/**
 * 六个风格指标。
 * 归一区间是拿几十款字实测标出来的（细体到粗黑、小篆到黑体都覆盖到了），
 * 改动前先跑 scripts/font_metrics.mjs 看分布。
 */
export function styleMetrics(font, opts = {}) {
  const chars = opts.chars || SAMPLE_CHARS;
  const rasterize = opts.rasterize || ((glyph, upm) => rasterizeGlyph(glyph, upm));
  const upm = font.unitsPerEm || 1000;
  const cmap = (font.tables.cmap && font.tables.cmap.glyphIndexMap) || {};

  const wRow = [];      // 竖笔的横向厚度
  const wCol = [];      // 横笔的纵向厚度
  const density = [];
  const coverage = [];
  const centroid = [];
  const straight = [];

  for (const ch of chars) {
    const gid = cmap[ch.codePointAt(0)];
    if (gid == null) continue;
    const glyph = font.glyphs.get(gid);
    if (!glyph) continue;
    const grid = rasterize(glyph, upm);
    if (grid) {
      let ink = 0; let my = 0;
      for (let y = 0; y < OUT; y++) {
        for (let x = 0; x < OUT; x++) {
          const a = grid[y * OUT + x];
          if (a > ALPHA) { ink++; my += y; }
        }
      }
      if (ink > 6) {
        density.push(ink / (OUT * OUT));
        centroid.push(my / ink / (OUT - 1));
        wRow.push(...runWidths(grid, true));
        wCol.push(...runWidths(grid, false));
      }
    }
    try {
      const bb = glyph.getBoundingBox();
      const w = (bb.x2 - bb.x1) / upm;
      const h = (bb.y2 - bb.y1) / upm;
      if (w > 0 && h > 0) coverage.push(clamp01(w) * clamp01(h));
    } catch (e) { /* 有些字形的 bbox 取不到，跳过 */ }
    const sr = straightRatio(glyph, upm);
    if (sr != null) straight.push(sr);
  }

  if (!density.length) return null;

  const wV = mean(wRow);          // 竖笔厚度（格子单位）
  const wH = mean(wCol);
  const weight = (wV + wH) / 2 / OUT;      // 相对字身高度
  const contrast = Math.abs(wV - wH) / Math.max(wV, wH, 1);

  const raw = {
    weight,                                  // 笔画粗细（相对）
    density: mean(density),                  // 墨量
    contrast,                                // 横竖反差
    straight: mean(straight),                // 方直度
    coverage: mean(coverage),                // 字面率
    centroid: mean(centroid)                 // 重心（0 顶 / 1 底）
  };

  const score = {
    weight: pct(weight, 0.03, 0.26),
    density: pct(raw.density, 0.08, 0.5),
    contrast: pct(contrast, 0.03, 0.6),
    straight: pct(raw.straight, 0.02, 0.72),
    coverage: pct(raw.coverage, 0.2, 0.92),
    centroid: pct(1 - raw.centroid, 0.33, 0.62)   // 越靠上分越高，读起来更直观
  };

  return { raw, score, words: wordsOf(score), samples: density.length };
}

const band = (v, cuts, labels) => labels[cuts.findIndex((c) => v < c)] ?? labels[labels.length - 1];

/** 判词按 0–100 的分档说，和雷达图上的位置一致，不会出现「图上在中间、嘴里说很粗」 */
function wordsOf(s) {
  return {
    weight: band(s.weight, [18, 36, 58, 80], ['极细', '细', '常规', '偏粗', '很粗']),
    density: band(s.density, [20, 38, 58, 78], ['疏', '偏疏', '适中', '偏密', '很密']),
    contrast: band(s.contrast, [12, 26, 45, 65], ['匀', '略有反差', '反差明显', '反差大', '反差极大']),
    straight: band(s.straight, [18, 38, 60, 82], ['极圆润', '圆润', '半方圆', '方正', '极方正']),
    coverage: band(s.coverage, [26, 44, 62, 80], ['小字面', '偏小', '适中', '偏满', '满字面']),
    centroid: band(s.centroid, [30, 46, 62, 78], ['重心很低', '偏低', '居中', '偏高', '很高'])
  };
}

/** 指标键与中文名，页面按这个顺序画图 */
export const METRIC_LABELS = [
  { key: 'weight', name: '笔画粗细' },
  { key: 'density', name: '墨量密度' },
  { key: 'contrast', name: '横竖反差' },
  { key: 'straight', name: '方直度' },
  { key: 'coverage', name: '字面率' },
  { key: 'centroid', name: '重心高度' }
];