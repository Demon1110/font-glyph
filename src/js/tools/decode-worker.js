/**
 * 反混淆匹配线程
 *
 * 分工：
 *   主线程 — 解析字体拿 cmap / 字形名；把「候选字符」用系统字体画成 32×32 的灰度格子传过来
 *   这里   — 把字体里每个字形按轮廓画成同样的格子，与候选比对
 *
 * 为什么放线程里：8000 字形的字体会做上亿次浮点乘加，放主线程页面会僵住好几秒到几十秒。
 *
 * 比对分三档逐级收窄：
 *   1. 按墨量二分查找，只取墨量相近的候选
 *   2. 8 维结构特征（墨量 / 重心 / 宽高比 / 四象限墨量）算距离，留最像的 64 个
 *   3. 这 64 个再做 32×32 = 1024 维归一化相关性比对
 * 同时记下第二名，两个分数太接近就是「没把握」，交回页面标注。
 *
 * 候选与字形都走同一个 describe()，保证两边口径一致。
 */

importScripts('../vendor/opentype.min.js');

const R = 64;                  // 渲染画布尺寸
const OUT = 32;                // 归一化后的格子数
const DIM = OUT * OUT;         // 描述子维度
const FEAT = 8;                // 结构特征维度
const COARSE = 8;              // 粗描述子：8×8 分块，用于初筛
const CDIM = COARSE * COARSE;
const KEEP = 96;               // 进入精比的候选数
const ALPHA = 40;              // 判定为墨迹的透明度阈值

let cSrc, ctxSrc, cDst, ctxDst;

function setupCanvas() {
  if (!cSrc) {
    cSrc = new OffscreenCanvas(R, R);
    ctxSrc = cSrc.getContext('2d', { willReadFrequently: true });
    cDst = new OffscreenCanvas(OUT, OUT);
    ctxDst = cDst.getContext('2d', { willReadFrequently: true });
  }
}

/** 32×32 灰度格子 → 归一化向量（去均值、单位化）+ 结构特征 */
function describe(grid, vec, vecOff, feat, featOff) {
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

  let mean = sum / DIM;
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

/** 把 cSrc 上的墨迹裁到外接框、等比缩进 OUT×OUT，返回 32×32 灰度格子 */
function rasterize() {
  const img = ctxSrc.getImageData(0, 0, R, R).data;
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
  ctxDst.clearRect(0, 0, OUT, OUT);
  ctxDst.drawImage(cSrc, x0, y0, w, h, (OUT - dw) / 2, (OUT - dh) / 2, dw, dh);

  const d = ctxDst.getImageData(0, 0, OUT, OUT).data;
  const grid = new Uint8Array(DIM);
  for (let i = 0; i < DIM; i++) grid[i] = d[i * 4 + 3];
  return grid;
}

/** 用 opentype 的轮廓把字形画出来 */
function glyphGrid(glyph, upm) {
  setupCanvas();
  ctxSrc.setTransform(1, 0, 0, 1, 0, 0);
  ctxSrc.clearRect(0, 0, R, R);
  const size = R * 0.9;
  const scale = size / upm;
  const adv = (glyph.advanceWidth || upm) * scale;
  const x = Math.max(0.5, (R - adv) / 2);
  const y = (R + size * 0.76) / 2;
  try {
    const p = glyph.getPath(x, y, size);
    p.fill = '#000';
    p.draw(ctxSrc);
  } catch (e) {
    return null;
  }
  return rasterize();
}

function cosine(a, b, bOff) {
  let s = 0;
  for (let i = 0; i < DIM; i++) s += a[i] * b[bOff + i];
  return s;
}

/** 32×32 灰度格子 → 8×8 分块墨量，并算出模长（初筛用，比逐点比对便宜 16 倍） */
function coarseOf(grid, out, off) {
  const blk = OUT / COARSE;   // 4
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

self.onmessage = (e) => {
  const msg = e.data;
  if (!msg || msg.type !== 'match') return;
  try {
    run(msg);
  } catch (err) {
    self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
};

function run({ buffer, chars, raw, mode, verify }) {
  const t0 = Date.now();
  const rawU8 = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const font = opentype.parse(buffer);
  const upm = font.unitsPerEm || 1000;
  const cmap = (font.tables.cmap && font.tables.cmap.glyphIndexMap) || {};
  const cps = Object.keys(cmap).map(Number).sort((a, b) => a - b);

  const candN = chars.length;
  if (mode === 'name' || (!chars.length && mode !== 'outline')) {
    self.postMessage({ type: 'done', results: [], ms: 0, cand: candN });
    return;
  }
  if (mode !== 'outline' && !verify) {
    self.postMessage({ type: 'done', results: [], ms: 0, cand: candN });
    return;
  }
  if (!candN) {
    self.postMessage({ type: 'done', results: [], ms: 0, cand: 0, note: 'empty-pool' });
    return;
  }

  // 候选：一次性把灰度格子转成向量、结构特征、8×8 粗描述子
  const cVec = new Float32Array(candN * DIM);
  const cFeat = new Float32Array(candN * FEAT);
  const cCoarse = new Float32Array(candN * CDIM);
  const cNorm = new Float32Array(candN);
  const alive = new Uint8Array(candN);
  for (let i = 0; i < candN; i++) {
    const g = rawU8.subarray(i * DIM, (i + 1) * DIM);
    if (!describe(g, cVec, i * DIM, cFeat, i * FEAT)) continue;
    cNorm[i] = coarseOf(g, cCoarse, i * CDIM);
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

  const keep = new Int32Array(KEEP);
  const keepD = new Float32Array(KEEP);
  const gVec = new Float32Array(DIM);
  const gFeat = new Float32Array(FEAT);
  const gCoarse = new Float32Array(CDIM);
  const results = [];
  const step = Math.max(1, Math.floor(cps.length / 80));

  for (let gi = 0; gi < cps.length; gi++) {
    const cp = cps[gi];
    const glyph = font.glyphs.get(cmap[cp]);
    const grid = glyph ? glyphGrid(glyph, upm) : null;
    if (grid && describe(grid, gVec, 0, gFeat, 0)) {
      const gNorm = coarseOf(grid, gCoarse, 0);
      const lo = binLo(gFeat[0] * 0.6);
      const hi = binLo(gFeat[0] * 1.6 + 0.03);
      let n = 0;
      // 初筛：8×8 分块墨量分布的相关性，比 4 个标量特征稳得多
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
        // 只留前三名，页面要用它来判断「字形名那个字」到底差多少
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

    if (gi % step === 0) {
      self.postMessage({ type: 'progress', done: gi + 1, total: cps.length });
    }
  }

  self.postMessage({ type: 'done', results, ms: Date.now() - t0, cand: order.length });
}