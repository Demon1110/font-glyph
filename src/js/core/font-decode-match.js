/**
 * 反混淆的比对核心（纯计算，无 DOM）
 *
 * 输入是两边的「32×32 灰度格子」（0–255 的墨迹覆盖度）：
 *   - 字体里每个字形，按 opentype 轮廓画一张
 *   - 候选字符，按参考字体渲染一批
 * 输出每个码点最像的候选、分数、与第二名的差距。
 *
 * 为什么单独一层：主线程、Worker、Node 服务端都要跑同一套逻辑，
 * 只有「往哪张画布上画」不同，所以画布由 makeCanvas 注入，这里不出现 document / OffscreenCanvas。
 *
 * 比对分三档逐级收窄，8000 字形 × 7000 候选只算几十万次乘加：
 *   1. 按墨量二分，只取墨量相近的一段候选
 *   2. 8×8 分块墨量的余弦，留最像的 KEEP 个
 *   3. 这 KEEP 个再做 32×32 = 1024 维归一化相关性比对
 */

export const GRID = 64;        // 字形绘制画布边长
export const OUT = 32;         // 归一化后的格子数
export const DIM = OUT * OUT;  // 描述子维度
export const FEAT = 8;         // 结构特征维度
export const COARSE = 8;       // 粗描述子：8×8 分块
export const CDIM = COARSE * COARSE;
export const KEEP = 96;        // 进入精比的候选数
export const ALPHA = 40;       // 判定为墨迹的灰度阈值

/** 32×32 灰度格子 → 去均值单位化向量 + 8 维结构特征；空字形返回 false */
export function describeGrid(grid, vec, vecOff, feat, featOff) {
  let ink = 0, mx = 0, my = 0, sum = 0;
  let x0 = OUT, y0 = OUT, x1 = -1, y1 = -1;
  const q = [0, 0, 0, 0];
  for (let y = 0; y < OUT; y++) {
    for (let x = 0; x < OUT; x++) {
      const a = grid[y * OUT + x];
      sum += a;
      const right = x >= OUT / 2;
      const bottom = y >= OUT / 2;
      q[(bottom ? 2 : 0) + (right ? 1 : 0)] += a;
      if (a > ALPHA) {
        ink++;
        mx += x;
        my += y;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (!ink) return false;

  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const qt = q[0] + q[1] + q[2] + q[3] || 1;
  feat[featOff] = ink / DIM;
  feat[featOff + 1] = mx / ink / OUT;
  feat[featOff + 2] = my / ink / OUT;
  feat[featOff + 3] = w > h ? (w - h) / (w + h) : -(h - w) / (w + h);
  feat[featOff + 4] = q[0] / qt;
  feat[featOff + 5] = q[1] / qt;
  feat[featOff + 6] = q[2] / qt;
  feat[featOff + 7] = q[3] / qt;

  const mean = sum / DIM;
  let norm = 0;
  for (let i = 0; i < DIM; i++) {
    const v = grid[i] - mean;
    vec[vecOff + i] = v;
    norm += v * v;
  }
  norm = Math.sqrt(norm);
  if (!norm) return false;
  for (let i = 0; i < DIM; i++) vec[vecOff + i] /= norm;
  return true;
}

/** 32×32 灰度格子 → 8×8 分块墨量，返回模长（初筛用，比逐点比对便宜 16 倍） */
export function coarseOfGrid(grid, out, off) {
  const blk = OUT / COARSE;
  let norm = 0;
  for (let by = 0; by < COARSE; by++) {
    for (let bx = 0; bx < COARSE; bx++) {
      let s = 0;
      for (let y = 0; y < blk; y++) {
        const row = (by * blk + y) * OUT + bx * blk;
        for (let x = 0; x < blk; x++) s += grid[row + x];
      }
      out[off + by * COARSE + bx] = s;
      norm += s * s;
    }
  }
  return Math.sqrt(norm) || 1;
}

/**
 * 画布工厂：返回 { canvas, ctx, read() }。
 * read() 返回整张画布的 RGBA（Uint8ClampedArray），由调用方负责尺寸一致。
 * 浏览器里传 OffscreenCanvas / document.createElement 的版本，Node 里传 node-canvas。
 */
export function defaultCanvasFactory() {
  if (typeof OffscreenCanvas === 'function') {
    return (w, h) => {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      return { canvas, ctx, read: () => ctx.getImageData(0, 0, w, h).data };
    };
  }
  if (typeof document !== 'undefined' && document.createElement) {
    return (w, h) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      return { canvas, ctx, read: () => ctx.getImageData(0, 0, w, h).data };
    };
  }
  throw new Error('当前环境没有 canvas，请通过 makeCanvas 注入画布工厂');
}

/** 把一张画布上的墨迹裁到外接框、等比缩进 32×32，返回灰度格子 */
export function gridFromCanvas(surface, tmp) {
  const img = surface.read();
  const R = GRID;
  let x0 = R, y0 = R, x1 = -1, y1 = -1;
  for (let y = 0; y < R; y++) {
    for (let x = 0; x < R; x++) {
      if (img[(y * R + x) * 4 + 3] > ALPHA) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;

  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const s = OUT / Math.max(w, h);
  const dw = Math.max(1, w * s);
  const dh = Math.max(1, h * s);
  const dctx = tmp.ctx;
  dctx.clearRect(0, 0, OUT, OUT);
  dctx.drawImage(surface.canvas, x0, y0, w, h, (OUT - dw) / 2, (OUT - dh) / 2, dw, dh);

  const d = tmp.read();
  const grid = new Uint8Array(DIM);
  for (let i = 0; i < DIM; i++) grid[i] = d[i * 4 + 3];
  return grid;
}

/**
 * 造一个字形栅格化器：复用两块画布，别每个字形都新建一次。
 * 8000 字形 × 两 canvas，新建的开销比比对本身还大（实测慢 4 倍）。
 */
export function createGlyphRasterizer(makeCanvas) {
  let src = null;
  let tmp = null;
  return function rasterize(glyph, upm) {
    if (!src) {
      src = makeCanvas(GRID, GRID);
      tmp = makeCanvas(OUT, OUT);
    }
    const ctx = src.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, GRID, GRID);
    const size = GRID * 0.9;
    const scale = size / upm;
    const adv = (glyph.advanceWidth || upm) * scale;
    const x = Math.max(0.5, (GRID - adv) / 2);
    const y = (GRID + size * 0.76) / 2;
    try {
      const p = glyph.getPath(x, y, size);
      p.fill = '#000';
      p.draw(ctx);
    } catch (e) {
      return null;
    }
    return gridFromCanvas(src, tmp);
  };
}

function cosine(a, b, bOff) {
  let s = 0;
  for (let i = 0; i < DIM; i++) s += a[i] * b[bOff + i];
  return s;
}

/**
 * 逐个码点比对。
 *
 * @param {object}   opts
 * @param {object}   opts.font      opentype 解析结果
 * @param {number[]} opts.cps       要比对的码点（升序）
 * @param {string[]} opts.chars     候选字符，raw 里第 i 个格子对应的就是它
 * @param {Uint8Array} opts.raw     候选的灰度格子，长度 = chars.length × 1024
 * @param {Function} opts.makeCanvas 画布工厂，见 defaultCanvasFactory
 * @param {Function} [opts.onProgress] (done, total) => void
 * @param {Function} [opts.onYield]   每处理若干字形让出一次事件循环（主线程用）
 * @param {Function} [opts.isAborted] 返回 true 则提前结束
 * @returns {Promise<Array>} [{cp, char, score, margin, top, scores}]
 */
export async function matchAll(opts) {
  const { font, cps, chars, raw, makeCanvas } = opts;
  const onProgress = opts.onProgress || null;
  const onYield = opts.onYield || null;
  const isAborted = opts.isAborted || null;

  const candN = chars.length;
  if (!candN) return [];
  const rawU8 = raw instanceof Uint8Array ? raw : new Uint8Array(raw);

  // 候选：一次性转成向量、结构特征、8×8 粗描述子
  const cVec = new Float32Array(candN * DIM);
  const cFeat = new Float32Array(candN * FEAT);
  const cCoarse = new Float32Array(candN * CDIM);
  const cNorm = new Float32Array(candN);
  const alive = new Uint8Array(candN);
  for (let i = 0; i < candN; i++) {
    const g = rawU8.subarray(i * DIM, (i + 1) * DIM);
    if (!describeGrid(g, cVec, i * DIM, cFeat, i * FEAT)) continue;
    cNorm[i] = coarseOfGrid(g, cCoarse, i * CDIM);
    alive[i] = 1;
  }

  // 按墨量排序，便于二分取窗口
  const order = [];
  for (let i = 0; i < candN; i++) if (alive[i]) order.push(i);
  order.sort((a, b) => cFeat[a * FEAT] - cFeat[b * FEAT]);
  const inks = new Float32Array(order.length);
  for (let i = 0; i < order.length; i++) inks[i] = cFeat[order[i] * FEAT];

  const binLo = (v) => {
    let lo = 0, hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (inks[mid] < v) lo = mid + 1; else hi = mid;
    }
    return lo;
  };

  const upm = font.unitsPerEm || 1000;
  const cmap = (font.tables.cmap && font.tables.cmap.glyphIndexMap) || {};
  // 字形栅格化：默认走纯 JS 轮廓填充（不依赖 canvas），传了 makeCanvas 又没给 rasterize 才用 canvas
  const rasterize = opts.rasterize
    || createGlyphRasterizer(makeCanvas || defaultCanvasFactory());
  const keep = new Int32Array(KEEP);
  const keepD = new Float32Array(KEEP);
  const gVec = new Float32Array(DIM);
  const gFeat = new Float32Array(FEAT);
  const gCoarse = new Float32Array(CDIM);
  const results = [];
  const step = Math.max(1, Math.floor(cps.length / 80));

  for (let gi = 0; gi < cps.length; gi++) {
    if (isAborted && isAborted()) break;
    const cp = cps[gi];
    const gid = cmap[cp];
    const glyph = gid == null ? null : font.glyphs.get(gid);
    const grid = glyph ? rasterize(glyph, upm) : null;
    if (grid && describeGrid(grid, gVec, 0, gFeat, 0)) {
      const gNorm = coarseOfGrid(grid, gCoarse, 0);
      const lo = binLo(gFeat[0] * 0.6);
      const hi = binLo(gFeat[0] * 1.6 + 0.03);
      let n = 0;
      // 初筛：8×8 分块墨量分布的相关性，比几个标量特征稳得多
      for (let oi = lo; oi < hi; oi++) {
        const ci = order[oi];
        let dot = 0;
        const off = ci * CDIM;
        for (let k = 0; k < CDIM; k++) dot += gCoarse[k] * cCoarse[off + k];
        const d = -(dot / (gNorm * cNorm[ci]));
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
      let best = -1, bestS = -1, second = -1;
      const top = [];
      for (let j = 0; j < n; j++) {
        const ci = keep[j];
        const s = cosine(gVec, cVec, ci * DIM);
        if (s > bestS) { second = bestS; bestS = s; best = ci; }
        else if (s > second) second = s;
        // 只留前三名，页面要用它判断「字形名那个字」到底差多少
        if (top.length < 3) {
          top.push([chars[ci], s]);
          top.sort((a, b) => b[1] - a[1]);
        } else if (s > top[2][1]) {
          top[2] = [chars[ci], s];
          top.sort((a, b) => b[1] - a[1]);
        }
      }
      if (best >= 0) {
        results.push({
          cp,
          char: chars[best],
          score: Math.round(bestS * 1000) / 1000,
          margin: Math.round((bestS - Math.max(second, 0)) * 1000) / 1000,
          top: top.map((t) => t[0]),
          scores: top.map((t) => Math.round(t[1] * 1000) / 1000)
        });
      }
    }

    if (onProgress && (gi % step === 0 || gi === cps.length - 1)) onProgress(gi + 1, cps.length);
    if (onYield && (gi & 127) === 127) await onYield();
  }

  return results;
}