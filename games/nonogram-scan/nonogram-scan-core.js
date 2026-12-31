/**
 * nonogram-scan-core.js
 * 数织（Nonogram）截图识别的纯逻辑层：灰度化、Otsu 二值化、网格线检测、
 * 线索数字切块与归一化、行列约束求解、错线索定位。
 *
 * 全部是纯函数，不碰 DOM。数字的「字体模板匹配」放在页面层做（需要 canvas 渲染字形），
 * 这里只提供归一化后的墨迹特征与距离度量。
 *
 * 单元格状态：BLACK=1 实心 / WHITE=0 空白 / UNKNOWN=2 未定
 */

export const BLACK = 1;
export const WHITE = 0;
export const UNKNOWN = 2;

/* ============================ 1. 图像预处理 ============================ */

/** RGBA 像素 → 灰度（透明区域按白纸合成，避免右上角透明蒙层被当成墨） */
export function toGray(rgba, w, h) {
  const n = w * h;
  const out = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    let r = rgba[p];
    let g = rgba[p + 1];
    let b = rgba[p + 2];
    const a = rgba[p + 3];
    if (a < 255) {
      const k = 255 - a;
      r = (r * a + 255 * k) / 255;
      g = (g * a + 255 * k) / 255;
      b = (b * a + 255 * k) / 255;
    }
    // BT.601 定点近似
    out[i] = (r * 77 + g * 150 + b * 29) >> 8;
  }
  return out;
}

/** Otsu 全局阈值。数织题目基本是白底黑线，双峰很明显，够用且快 */
export function otsu(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  if (!total) return 128;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 128;
  let bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) {
      bestVar = v;
      best = t;
    }
  }
  return best;
}

/** 二值化：1 表示墨（暗） */
export function binarize(gray, threshold) {
  const t = threshold == null ? otsu(gray) : threshold;
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < out.length; i++) out[i] = gray[i] <= t ? 1 : 0;
  return out;
}

/**
 * 局部自适应二值化：像素比「邻域均值 - delta」暗就算墨。
 *
 * 数织 App / 网页版的网格线常常是 #eee 这种极浅的灰，全局 Otsu 只会把深色数字
 * 判成墨、把网格线丢成背景，于是整条检测链路找不到贯穿棋盘的线。局部阈值只看
 * 邻域，细线的微弱灰度差也能捞出来，同时大片纯色区域（包括浅色高亮带）不受影响。
 */
export function adaptiveBinarize(gray, w, h, win = 9, delta = 6) {
  const half = win >> 1;
  const W1 = w + 1;
  // 积分图：sum[(y)*(w+1) + x] 是左上角 (0,0)-(x-1,y-1) 的灰度和
  const sum = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const base = (y + 1) * W1;
    const prev = y * W1;
    for (let x = 0; x < w; x++) {
      rowSum += gray[y * w + x];
      sum[base + x + 1] = sum[prev + x + 1] + rowSum;
    }
  }

  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = y - half < 0 ? 0 : y - half;
    const y1 = y + half + 1 > h ? h : y + half + 1;
    const areaY = y1 - y0;
    for (let x = 0; x < w; x++) {
      const x0 = x - half < 0 ? 0 : x - half;
      const x1 = x + half + 1 > w ? w : x + half + 1;
      const area = areaY * (x1 - x0);
      const s =
        sum[y1 * W1 + x1] - sum[y0 * W1 + x1] - sum[y1 * W1 + x0] + sum[y0 * W1 + x0];
      const mean = s / area;
      out[y * w + x] = gray[y * w + x] < mean - delta ? 1 : 0;
    }
  }
  return out;
}

/**
 * 按「比底色暗」判墨：阈值取灰度中位数减 delta。
 *
 * 数织 App 的网格线常是 #eee 级浅灰，Otsu 会把它们丢成背景。用全局背景做参照而不是
 * 邻域均值，好处是判据只看单个像素，线条在交叉点不会因为邻域变暗而断开——
 * 这正是局部自适应阈值在这种密集网格上的死穴。
 */
export function darkBinarize(gray, w, h, delta = 8) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

  // 背景 = 灰度中位数：数织图上绝大部分像素是底色
  let acc = 0;
  let bg = 255;
  const half = gray.length * 0.5;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= half) {
      bg = v;
      break;
    }
  }

  const t = Math.min(250, bg - delta);
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = gray[i] <= t ? 1 : 0;
  return out;
}

/** 行/列墨量投影 */
export function projections(mask, w, h) {
  const col = new Uint32Array(w);
  const row = new Uint32Array(h);
  for (let y = 0; y < h; y++) {
    const base = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[base + x]) {
        col[x]++;
        row[y]++;
      }
    }
  }
  return { col, row };
}

/* ============================ 2. 网格线检测 ============================ */

/**
 * 找「贯穿整幅图」的长直线。数织的网格线跨越整个棋盘，而线索数字的笔画只有字高那么长，
 * 用墨量相对峰值就能把两类分开。
 * axis='v' 找竖线（沿 x 投影），'h' 找横线。
 */
export function findStrongRuns(proj, size, minRatio = 0.5) {
  let max = 0;
  for (let i = 0; i < size; i++) if (proj[i] > max) max = proj[i];
  if (!max) return [];
  const limit = Math.max(4, max * minRatio);
  const runs = [];
  let start = -1;
  for (let i = 0; i <= size; i++) {
    const on = i < size && proj[i] >= limit;
    if (on && start < 0) {
      start = i;
    } else if (!on && start >= 0) {
      let peak = 0;
      for (let k = start; k < i; k++) if (proj[k] > peak) peak = proj[k];
      runs.push({ start, end: i - 1, center: (start + i - 1) / 2, width: i - start, ink: peak });
      start = -1;
    }
  }
  return runs;
}

/**
 * 每条候选线的最长连续墨段。网格线贯穿整个棋盘，线索区外框只贯穿线索区，
 * 两者的墨量可能都很大，但「长度」不同——这是把外框剔除出去最可靠的依据。
 *
 * gapMax 允许跨过少量断口：淡色网格线在交叉点、抗锯齿处常断一两个像素，
 * 直接算「严格连续」会把一条贯穿线切成一堆几百像素的碎片。
 */
export function lineSpans(mask, w, h, axis, gapMax = 3) {
  const n = axis === 'v' ? w : h;
  const m = axis === 'v' ? h : w;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    let bestLen = 0;
    let bestStart = -1;
    let run = 0;
    let start = -1;
    let gap = 0;
    for (let j = 0; j < m; j++) {
      const on = axis === 'v' ? mask[j * w + i] : mask[i * w + j];
      if (on) {
        if (start < 0) start = j;
        run += gap + 1;
        gap = 0;
        if (run > bestLen) {
          bestLen = run;
          bestStart = start;
        }
      } else if (start >= 0) {
        gap++;
        if (gap > gapMax) {
          run = 0;
          start = -1;
          gap = 0;
        }
      }
    }
    out[i] = { len: bestLen, start: bestStart, end: bestStart < 0 ? -1 : bestStart + bestLen - 1 };
  }
  return out;
}

/**
 * 把一组线位置拟合成等差数列，容忍中间漏检（按步长插值补回）。
 *
 * 这里是识别成败的关键：截图里每 5 格有一条 3px 粗线，如果按"相邻差分"直接推格宽，
 * 会把粗线当成一格，格宽算成 5 倍。用"run 中心 + 等差最优拟合"就不会踩这个坑。
 *
 * 返回 { step, start, count, lines, residual } 或 null。
 */
export function fitEquidistant(centers, opts = {}) {
  const tol = opts.tol || 0.3;
  const list = Array.from(centers).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (list.length < 2) return null;

  const diffs = [];
  for (let i = 1; i < list.length; i++) {
    const d = list[i] - list[i - 1];
    if (d > 1.5) diffs.push(d);
  }
  if (!diffs.length) return null;

  // 候选步长：相邻差本身，以及它的 1/k（应对中间漏掉了线）
  const cand = new Set();
  for (const d of diffs) {
    for (let k = 1; k <= 5; k++) cand.add(+(d / k).toFixed(3));
  }

  let best = null;
  const last = list[list.length - 1];
  for (const step of cand) {
    if (step < 5) continue; // 25×25 的格宽也不会低于 5px
    for (const origin of list) {
      const hits = [];
      let residual = 0;
      for (let k = 0; k < 64; k++) {
        const target = origin + k * step;
        if (target > last + step * tol) break;
        let nearest = -1;
        let nd = Infinity;
        for (let i = 0; i < list.length; i++) {
          const dd = Math.abs(list[i] - target);
          if (dd < nd) {
            nd = dd;
            nearest = i;
          }
        }
        if (nearest >= 0 && nd <= step * tol) {
          if (!hits.includes(nearest)) hits.push(nearest);
          residual += nd;
        }
      }
      if (hits.length < 2) continue;
      hits.sort((a, b) => a - b);
      const first = list[hits[0]];
      const end = list[hits[hits.length - 1]];
      const count = Math.round((end - first) / step) + 1;
      // 解释率：跨这么多格里，实际观测到几条。步长取小了会让 count 虚高、解释率骤降，
      // 这正是"16 条线配 57 个格"的欠拟合，必须排除。
      const explain = hits.length / count;
      if (explain < 0.65) continue;
      const avgRes = residual / hits.length;
      if (avgRes > step * 0.2) continue;
      // 主项是「有效解释量」= 命中数 × 解释率：
      // 把恰好落在等距延长线上的线索区外框混进来时，hits 会多 1 但 count 会虚增，
      // explain 下降，乘起来反而变低，于是正解胜出。
      const score = hits.length * explain * 100 + Math.min(step, 60) * 0.05 - (avgRes / step) * 20;
      if (!best || score > best.score) {
        best = { score, step, originIndex: hits[0], lastIndex: hits[hits.length - 1], hits: hits.length };
      }
    }
  }
  if (!best) return null;

  const start = list[best.originIndex];
  const end = list[best.lastIndex];
  const count = Math.round((end - start) / best.step) + 1;
  if (count < 2) return null;
  const step = (end - start) / (count - 1);
  const lines = [];
  for (let i = 0; i < count; i++) lines.push(start + i * step);

  // 残差复核：每条线附近都得有真实观测，否则说明拟合歪了
  let miss = 0;
  let maxRes = 0;
  for (const line of lines) {
    let nd = Infinity;
    for (const c of list) nd = Math.min(nd, Math.abs(c - line));
    if (nd > step * 0.28) miss++;
    if (nd > maxRes) maxRes = nd;
  }
  if (miss > Math.max(1, Math.floor(count * 0.15))) return null;

  return { step, start, count, lines, maxResidual: maxRes };
}

/**
 * 图像分析主入口。
 * 输入已灰度化的 Uint8Array，返回网格几何 + 每行/每列线索数字的包围盒。
 * 数字识别（字体模板）由页面层完成。
 *
 * 返回：
 * {
 *   ok: true,
 *   threshold, mask, width, height,
 *   grid: { x0, y0, stepX, stepY, cols, rows, x1, y1 },
 *   rowBoxes: [[{x,y,w,h}, ...], ...],   // 长度 rows
 *   colBoxes: [[...], ...],              // 长度 cols
 *   lineWidth: 外框/网格线平均宽度
 * }
 */
export function analyzeImage(gray, w, h) {
  const threshold = otsu(gray);

  // 网格必须占图面足够大的比例，否则多半是把文字笔画误当成了线
  // （App 截图里字体粗、笔画密，Otsu 下很容易凑出几条等距假线）。
  const good = (det) => {
    if (!det.ok) return false;
    const area = (det.x1 - det.x0) * (det.y1 - det.y0);
    return area / (w * h) >= 0.12;
  };

  let mask = binarize(gray, threshold);
  let det = detectGrid(mask, w, h);
  let mode = 'otsu';

  // 浅灰网格线会被全局阈值丢成背景：依次换「比底色暗」和「比邻域暗」两种判据再找
  if (!good(det)) {
    const attempts = [
      ['dark', darkBinarize(gray, w, h)],
      ['adaptive', adaptiveBinarize(gray, w, h)]
    ];
    let lastReason = det.ok ? '网格区域太小，像是把文字当成了线' : det.reason;
    let found = false;
    for (const [name, mk] of attempts) {
      const d = detectGrid(mk, w, h);
      if (good(d)) {
        det = d;
        mask = mk;
        mode = name;
        found = true;
        break;
      }
      lastReason = d.ok ? '网格区域太小，像是把文字当成了线' : d.reason;
    }
    if (!found) return { ok: false, reason: lastReason };
  }

  const { x0, y0, stepX, stepY, x1, y1, cols, rows, lineWidth } = det;

  // 行线索区：左上（y0..y1 区间内），列线索区：上方（x0..x1 区间内）。
  // 线索带的贴网格侧要让开网格线本身：数字常常紧贴边框，band 多含一行线就会
  // 让「数字 + 那条线」粘成贯穿整带的墨块，被当成外框整块剔掉。
  const gutter = Math.max(1, Math.round(lineWidth) + 1);
  const rowsBox = { x: 0, y: Math.max(0, Math.round(y0)), w: Math.max(1, Math.round(x0) - gutter), h: Math.round(y1 - y0) };
  const colsBox = { x: Math.round(x0), y: 0, w: Math.round(x1 - x0), h: Math.max(1, Math.round(y0) - gutter) };

  const rowBoxes = [];
  for (let r = 0; r < rows; r++) {
    const top = y0 + r * stepY + lineWidth;
    const bottom = y0 + (r + 1) * stepY - lineWidth;
    rowBoxes.push(segmentDigits(mask, w, h, rowsBox, { x0: 0, x1: rowsBox.w, y0: top, y1: bottom }, 'x'));
  }

  const colBoxes = [];
  for (let c = 0; c < cols; c++) {
    const left = x0 + c * stepX + lineWidth;
    const right = x0 + (c + 1) * stepX - lineWidth;
    colBoxes.push(segmentDigits(mask, w, h, colsBox, { x0: left, x1: right, y0: 0, y1: colsBox.h }, 'y'));
  }

  // 列线索底部对齐、行线索右对齐，所以从贴网格的一侧往里收，遇到大间距就停。
  // 这样能自动甩掉 App 顶栏、金币、计时、工具栏里的文字，不用去猜界面结构。
  const trimTail = (groups, gapLimit) =>
    groups.map((boxes) => {
      if (boxes.length <= 1) return boxes;
      const keep = [];
      let i = boxes.length - 1;
      keep.unshift(boxes[i]);
      while (i > 0 && boxes[i].gapBefore <= gapLimit) {
        i--;
        keep.unshift(boxes[i]);
      }
      return keep;
    });

  const trimmedRows = trimTail(rowBoxes, stepX * 1.2);
  const trimmedCols = trimTail(colBoxes, stepY * 1.2);

  return {
    ok: true,
    threshold,
    mode,
    mask,
    width: w,
    height: h,
    grid: { x0, y0, stepX, stepY, cols, rows, x1, y1 },
    vLines: det.vLines,
    hLines: det.hLines,
    rowBoxes: trimmedRows,
    colBoxes: trimmedCols,
    lineWidth
  };
}

/**
 * 在一张二值图上找等距网格线。成功返回网格几何与拟合残差，失败返回原因。
 */
function detectGrid(mask, w, h) {
  const { col, row } = projections(mask, w, h);

  let vRuns = findStrongRuns(col, w, 0.5);
  let hRuns = findStrongRuns(row, h, 0.5);
  if (vRuns.length < 3 || hRuns.length < 3) {
    return { ok: false, reason: '找不到网格线，可能是图片太暗、线条太细，或者格子少于 2×2' };
  }

  // 排除过宽的「墨块」：App 里当前行/列的高亮带、卡片边框会整片判墨，
  // 它们比网格线宽一个量级，混进来会把等距拟合带偏。
  const widthLimit = Math.max(8, Math.round(Math.min(w, h) * 0.03));
  vRuns = vRuns.filter((r) => r.width <= widthLimit);
  hRuns = hRuns.filter((r) => r.width <= widthLimit);
  if (vRuns.length < 3 || hRuns.length < 3) {
    return { ok: false, reason: '网格线被大片墨块盖住了，截一张只含棋盘的图试试' };
  }

  // 剔除「跨度不合群」的线：网格线的连续墨段长度彼此接近，而线索区外框只贯穿线索区、
  // App 的卡片边框又往往比棋盘还长。基准取中位数而不是最大值——否则一条更长的界面线
  // 会把所有真正的网格线判成"太短"而整批删掉。
  const vSpans = lineSpans(mask, w, h, 'v');
  const hSpans = lineSpans(mask, w, h, 'h');
  const keepConsistentSpans = (runs, spans) => {
    if (!runs.length) return runs;
    const lens = runs
      .map((r) => spans[Math.min(spans.length - 1, Math.max(0, Math.round(r.center)))].len)
      .sort((a, b) => a - b);
    const med = lens[lens.length >> 1];
    if (med < 12) return runs;
    return runs.filter((r) => {
      const len = spans[Math.min(spans.length - 1, Math.max(0, Math.round(r.center)))].len;
      return len >= med * 0.85 && len <= med * 1.15;
    });
  };
  vRuns = keepConsistentSpans(vRuns, vSpans);
  hRuns = keepConsistentSpans(hRuns, hSpans);
  if (vRuns.length < 3 || hRuns.length < 3) {
    return { ok: false, reason: '网格线太短或图里有干扰，换一张只截棋盘的图试试' };
  }

  const vFit = fitEquidistant(vRuns.map((r) => r.center));
  const hFit = fitEquidistant(hRuns.map((r) => r.center));
  if (!vFit || !hFit) {
    return { ok: false, reason: '网格线不是等间距的，图片可能被拉伸或倾斜，换一张正向截图试试' };
  }

  const cols = vFit.count - 1;
  const rows = hFit.count - 1;
  if (cols < 2 || rows < 2 || cols > 60 || rows > 60) {
    return { ok: false, reason: `识别到 ${cols}×${rows} 格，超出 2~60 的支持范围` };
  }

  const stepX = vFit.step;
  const stepY = hFit.step;
  const lineWidth = Math.round(
    (vRuns.concat(hRuns).reduce((a, r) => a + r.width, 0) / (vRuns.length + hRuns.length)) || 1
  );

  return {
    ok: true,
    x0: vFit.start,
    y0: hFit.start,
    stepX,
    stepY,
    x1: vFit.start + stepX * cols,
    y1: hFit.start + stepY * rows,
    cols,
    rows,
    vLines: vFit.lines,
    hLines: hFit.lines,
    lineWidth
  };
}

/**
 * 在一条线（行或列）的区域内按主轴投影切出数字块。
 *
 * area/band 都是整图坐标；axis='x' 表示数字横向排列（行线索），'y' 表示纵向排列（列线索）。
 * 切完再做一次宽度复核：明显过宽的块视为两个数字粘连，从最细的一列劈开。
 */
function segmentDigits(mask, w, h, area, band, axis) {
  const bx = Math.max(0, Math.round(band.x0));
  const bw = Math.max(1, Math.round(band.x1) - bx);
  const by = Math.max(0, Math.round(band.y0));
  const bh = Math.max(1, Math.round(band.y1) - by);
  if (bw < 3 || bh < 3) return [];

  // 主轴投影：axis='x' 时按列统计
  const n = axis === 'x' ? bw : bh;
  const m = axis === 'x' ? bh : bw;
  const proj = new Uint32Array(n);
  const inkTop = new Int32Array(n).fill(-1);
  const inkBottom = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const px = axis === 'x' ? bx + i : bx + j;
      const py = axis === 'x' ? by + j : by + i;
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      if (mask[py * w + px]) {
        proj[i]++;
        if (inkTop[i] < 0) inkTop[i] = j;
        inkBottom[i] = j;
      }
    }
  }

  const boxes = [];
  // 线索区外框、网格边框本身也是墨，它们会在切块里冒出来，特征是在「垂直于排列轴」的方向
  // 占满整条带（数字只占字高那么一点）。按这个比例剔除。
  const crossLimit = (axis === 'x' ? bh : bw) * 0.9;
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const on = i < n && proj[i] > 0;
    if (on && start < 0) {
      start = i;
    } else if (!on && start >= 0) {
      let top = Infinity;
      let bottom = -1;
      for (let k = start; k < i; k++) {
        if (inkTop[k] >= 0) top = Math.min(top, inkTop[k]);
        bottom = Math.max(bottom, inkBottom[k]);
      }
      if (bottom >= 0 && top !== Infinity) {
        const box = axis === 'x'
          ? { x: bx + start, y: by + top, w: i - start, h: bottom - top + 1, gapBefore: 0 }
          : { x: bx + top, y: by + start, w: bottom - top + 1, h: i - start, gapBefore: 0 };
        const cross = axis === 'x' ? box.h : box.w;
        if (cross < crossLimit) boxes.push(box);
      }
      start = -1;
    }
  }
  if (boxes.length < 2) return boxes;

  // 主轴尺寸的中位数 = 一个数字沿排列方向有多长，用来定「粘连阈值」。
  // 注意必须取主轴（行线索取宽、列线索取高），取横向宽度会让高瘦的「1」「3」
  // 因为「高 16 > 宽 10 × 1.55」被误判成两个粘连数字劈开。
  const lens = boxes.map((b) => (axis === 'x' ? b.w : b.h)).sort((a, b) => a - b);
  const glyphSize = lens[Math.floor(lens.length / 2)];

  // 连通数字拆分：宽度明显超过 1.55 倍字高，说明两个数字贴在一起
  const split = [];
  for (const b of boxes) {
    const len = axis === 'x' ? b.w : b.h;
    if (len <= glyphSize * 1.55) {
      split.push(b);
      continue;
    }
    const parts = splitByThinnest(mask, w, h, b, axis, glyphSize);
    if (parts.length > 1) split.push(...parts);
    else split.push(b);
  }

  // 填 Gap：同一条线内相邻块的间距，用于判别「数字之间」还是「数字内部」
  for (let i = 1; i < split.length; i++) {
    const prev = split[i - 1];
    split[i].gapBefore = axis === 'x'
      ? split[i].x - (prev.x + prev.w)
      : split[i].y - (prev.y + prev.h);
  }
  return split;
}

/** 在最细的列/行处把粘连块劈成两半（用于「11」「10」这类贴一起的双位数字） */
function splitByThinnest(mask, w, h, box, axis, glyphSize) {
  const n = axis === 'x' ? box.w : box.h;
  const m = axis === 'x' ? box.h : box.w;
  const proj = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const px = axis === 'x' ? box.x + i : box.x + j;
      const py = axis === 'x' ? box.y + j : box.y + i;
      if (mask[py * w + px]) proj[i]++;
    }
  }
  const lo = Math.floor(glyphSize * 0.55);
  const hi = Math.floor(n * 0.95) - 1;
  let cut = -1;
  let minInk = Infinity;
  for (let i = Math.max(1, lo); i <= Math.min(n - 2, hi); i++) {
    if (proj[i] < minInk) {
      minInk = proj[i];
      cut = i;
    }
  }
  if (cut <= 0 || minInk > m * 0.5) return [box];

  if (axis === 'x') {
    return [
      { ...box, w: cut, gapBefore: 0 },
      { ...box, x: box.x + cut, w: box.w - cut, gapBefore: 0 }
    ];
  }
  return [
    { ...box, h: cut, gapBefore: 0 },
    { ...box, y: box.y + cut, h: box.h - cut, gapBefore: 0 }
  ];
}

/* ============================ 3. 字形特征 ============================ */

/**
 * 把一个数字块重采样成 gw×gh 的墨迹覆盖率网格（0~1）。
 *
 * 关键：必须保持宽高比再居中，不能把 bbox 直接拉满整个网格。
 * 直接拉伸会把「1」这种只有三四个像素宽的窄字形横向拉成一块实心，和「2」「5」撞车；
 * 等比缩放后窄字形仍居中留白，形状信息才保得住。
 */
export function glyphFeature(mask, w, h, box, gw = 10, gh = 14) {
  const out = new Float32Array(gw * gh);
  const bw = box.w;
  const bh = box.h;
  if (bw < 1 || bh < 1) return out;

  const scale = Math.min(gw / bw, gh / bh);
  const ox = (gw - bw * scale) / 2;
  const oy = (gh - bh * scale) / 2;

  for (let gy = 0; gy < gh; gy++) {
    const ya = (gy - oy) / scale;
    const yb = (gy + 1 - oy) / scale;
    const iy0 = Math.max(0, ya);
    const iy1 = Math.min(bh, yb);
    if (iy1 <= iy0) continue;
    for (let gx = 0; gx < gw; gx++) {
      const xa = (gx - ox) / scale;
      const xb = (gx + 1 - ox) / scale;
      const ix0 = Math.max(0, xa);
      const ix1 = Math.min(bw, xb);
      if (ix1 <= ix0) continue;

      const px0 = Math.max(0, Math.floor(box.x + ix0));
      const px1 = Math.min(w, Math.ceil(box.x + ix1));
      const py0 = Math.max(0, Math.floor(box.y + iy0));
      const py1 = Math.min(h, Math.ceil(box.y + iy1));
      let sum = 0;
      let cnt = 0;
      for (let y = py0; y < py1; y++) {
        for (let x = px0; x < px1; x++) {
          sum += mask[y * w + x];
          cnt++;
        }
      }
      if (cnt) out[gy * gw + gx] = sum / cnt;
    }
  }
  return out;
}

/** 特征距离：L1 平均差，宽高比只做轻微 tie-break（形状已经在特征里保留） */
export function glyphDistance(a, b, ratioA, ratioB) {
  if (!a.length || a.length !== b.length) return 1;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  const shape = d / a.length;
  const ratioPenalty = ratioA && ratioB ? Math.min(1, Math.abs(Math.log(ratioA / ratioB))) * 0.05 : 0;
  return shape + ratioPenalty;
}

/* ============================ 4. 线索文本 ============================ */

/** "2 5" / "2,5" / "0" → [2,5] / []；含非法字符返回 null */
export function parseClue(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return [];
  if (/^0+$/.test(s)) return [];
  const parts = s.split(/[^\d]+/).filter(Boolean);
  const nums = [];
  for (const p of parts) {
    const v = parseInt(p, 10);
    if (!Number.isFinite(v) || v > 99) return null;
    if (v > 0) nums.push(v);
  }
  return nums;
}

/** [2,5] → "2 5"；空线索显示 "0" */
export function formatClue(clue) {
  return clue && clue.length ? clue.join(' ') : '0';
}

/** 一条线索至少要占多少格（含段间空格） */
export function spanLength(clue) {
  if (!clue || !clue.length) return 0;
  let s = 0;
  for (const v of clue) s += v;
  return s + clue.length - 1;
}

/** 由 0/1 单元格序列反推线索（导出 / 校验用） */
export function cluesFromBits(bits) {
  const out = [];
  let run = 0;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === BLACK || bits[i] === 1) {
      run++;
    } else if (run) {
      out.push(run);
      run = 0;
    }
  }
  if (run) out.push(run);
  return out;
}

/** 由完整解反推全部行列线索 */
export function cluesFromGrid(grid, rows, cols) {
  const rowClues = [];
  for (let r = 0; r < rows; r++) rowClues.push(cluesFromBits(grid.subarray(r * cols, r * cols + cols)));
  const colClues = [];
  for (let c = 0; c < cols; c++) {
    const bits = new Uint8Array(rows);
    for (let r = 0; r < rows; r++) bits[r] = grid[r * cols + c];
    colClues.push(cluesFromBits(bits));
  }
  return { rowClues, colClues };
}

/* ============================ 5. 单线求解 ============================ */

/**
 * 单线约束传播：算出这条线上每个格子「在所有合法排布里」的取值。
 * 前后缀 DP，复杂度 O(n²·k)，n ≤ 60 时微不足道。
 *
 * 返回 Uint8Array(n)，值为 BLACK/WHITE/UNKNOWN；线索与本线已知格冲突时返回 null。
 */
export function lineSolve(n, clue, known, outBuf) {
  const k = clue.length;
  const out = outBuf && outBuf.length === n ? outBuf : new Uint8Array(n);

  // 空线索：整行必须全白
  if (k === 0) {
    for (let i = 0; i < n; i++) {
      if (known[i] === BLACK) return null;
      out[i] = WHITE;
    }
    return out;
  }

  // 奇数格快速否决
  let need = k - 1;
  for (const v of clue) need += v;
  if (need > n) return null;

  // 前缀可行表 ok[i*(k+1)+j]：前 i 格恰好排完前 j 段（j 段结束时是否已跳过间隔由转移保证）
  const ok = new Uint8Array((n + 1) * (k + 1));
  const rk = new Uint8Array((n + 1) * (k + 1));
  const idx = (i, j) => i * (k + 1) + j;

  // nextWhite[i]：从 i 起第一个已知白格的位置（没有则为 n）。
  // 用它把「[i, i+len) 内有没有白格」从逐格扫描降成一次比较。
  const nextWhite = new Int16Array(n + 1);
  nextWhite[n] = n;
  for (let i = n - 1; i >= 0; i--) nextWhite[i] = known[i] === WHITE ? i : nextWhite[i + 1];

  ok[idx(0, 0)] = 1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= k; j++) {
      if (!ok[idx(i, j)]) continue;
      // 放一格白的
      if (known[i] !== BLACK) ok[idx(i + 1, j)] = 1;
      // 从 i 开始放第 j 段（前提是这一格能黑）
      if (j < k && known[i] !== WHITE) {
        const len = clue[j];
        const end = i + len;
        if (end <= n && nextWhite[i] >= end) {
          if (end === n) {
            ok[idx(n, j + 1)] = 1;
          } else if (known[end] !== BLACK) {
            ok[idx(end + 1, j + 1)] = 1;
          }
        }
      }
    }
  }

  // 后缀可行表 rk[idx(i,j)]：从 i 开始放完第 j..k-1 段
  rk[idx(n, k)] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = k; j >= 0; j--) {
      let v = 0;
      if (known[i] !== BLACK && rk[idx(i + 1, j)]) v = 1;
      if (!v && j < k && known[i] !== WHITE) {
        const len = clue[j];
        const end = i + len;
        if (end <= n && nextWhite[i] >= end) {
          if (end === n) {
            if (j + 1 === k) v = 1;
          } else if (known[end] !== BLACK && rk[idx(end + 1, j + 1)]) {
            v = 1;
          }
        }
      }
      rk[idx(i, j)] = v;
    }
  }

  if (!ok[idx(n, k)]) return null;

  // 汇总：某格为黑的条件是「存在一个合法解把它覆盖」
  const canBlack = new Uint8Array(n);
  const canWhite = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= k; j++) {
      if (!ok[idx(i, j)]) continue;
      // 这一格放白
      if (known[i] !== BLACK && rk[idx(i + 1, j)]) {
        canWhite[i] = 1;
        break;
      }
    }
  }

  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let i = 0; i + len <= n; i++) {
      if (!ok[idx(i, j)]) continue;
      if (known[i] === WHITE) continue;
      const end = i + len;
      if (nextWhite[i] < end) continue;
      let rest;
      if (end === n) {
        rest = j + 1 === k;
      } else {
        rest = known[end] !== BLACK && rk[idx(end + 1, j + 1)] === 1;
      }
      if (!rest) continue;
      for (let t = i; t < end; t++) canBlack[t] = 1;
      if (end < n) canWhite[end] = 1;
    }
  }

  for (let i = 0; i < n; i++) {
    if (canBlack[i] && canWhite[i]) out[i] = UNKNOWN;
    else if (canBlack[i]) out[i] = BLACK;
    else if (canWhite[i]) out[i] = WHITE;
    else return null; // 既不能黑也不能白 → 矛盾
  }
  return out;
}

/**
 * 枚举一条线在给定已知格下所有合法排布（0/1 数组）。
 * 回溯按「整段摆放」递归：每段固定起点，间隙强制为白，并在摆放时即对照已知格剪枝。
 * 返回的每个 mask 都已与 known 的 BLACK/WHITE 一致。
 */
export function enumerateLineMasks(n, clue, known, limit = Infinity) {
  const runs = clue.filter((v) => v > 0);
  const masks = [];

  if (runs.length === 0) {
    for (let i = 0; i < n; i++) if (known[i] === BLACK) return masks;
    masks.push(new Array(n).fill(0));
    return masks;
  }

  const bits = new Array(n).fill(0);
  const place = (ri, start) => {
    if (masks.length >= limit) return;
    if (ri === runs.length) {
      for (let i = start; i < n; i++) bits[i] = 0;
      for (let i = 0; i < n; i++) {
        if (known[i] === BLACK && bits[i] !== 1) return;
        if (known[i] === WHITE && bits[i] !== 0) return;
      }
      masks.push(bits.slice());
      return;
    }
    const r = runs[ri];
    let remSum = 0;
    let remCount = 0;
    for (let k = ri + 1; k < runs.length; k++) {
      remSum += runs[k];
      remCount++;
    }
    const rem = remSum + Math.max(0, remCount - 1);
    const maxStart = n - r - rem;
    for (let s = start; s <= maxStart; s++) {
      if (masks.length >= limit) return;
      let bad = false;
      for (let i = start; i < s; i++) {
        if (known[i] === BLACK) { bad = true; break; }
      }
      if (!bad) {
        for (let i = s; i < s + r; i++) {
          if (known[i] === WHITE) { bad = true; break; }
        }
      }
      if (bad) continue;
      for (let i = start; i < s; i++) bits[i] = 0;
      for (let i = 0; i < r; i++) bits[s + i] = 1;
      place(ri + 1, s + r + 1);
      for (let i = s; i < s + r; i++) bits[i] = 0;
    }
  };
  place(0, 0);
  return masks;
}

/* ============================ 6. 整题求解 ============================ */

const nowMs = () =>
  typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

const NG_DEBUG =
  typeof process !== 'undefined' && process.env && process.env.NG_DEBUG ? true : false;

// 分支线的计数缓冲：内容会被反复覆盖，故每次先清零
let _cntBuf = new Float64Array(0);

/**
 * 一条线在已知格约束下有多少种合法排布（在 cap 处饱和）。
 * 用来挑「最紧」的那条线做分支——比「未知格最少」准得多。
 * 返回 0 表示这条线已经放不下了，外层可直接剪枝。
 */
function countLineMasks(n, clue, known, cap) {
  const k = clue.length;
  if (k === 0) {
    for (let i = 0; i < n; i++) if (known[i] === BLACK) return 0;
    return 1;
  }
  let need = k - 1;
  for (let i = 0; i < k; i++) need += clue[i];
  if (need > n) return 0;

  const W = k + 1;
  const size = (n + 1) * W;
  if (_cntBuf.length < size) _cntBuf = new Float64Array(size);
  const f = _cntBuf;
  f.fill(0, 0, size);
  f[0] = 1;

  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= k; j++) {
      const cur = f[i * W + j];
      if (!cur) continue;
      if (known[i] !== BLACK) {
        const p = (i + 1) * W + j;
        const t = f[p] + cur;
        f[p] = t > cap ? cap : t;
      }
      if (j < k && known[i] !== WHITE) {
        const len = clue[j];
        const end = i + len;
        if (end > n) continue;
        let bad = false;
        for (let t2 = i; t2 < end; t2++) {
          if (known[t2] === WHITE) {
            bad = true;
            break;
          }
        }
        if (bad) continue;
        if (end === n) {
          const p = n * W + (j + 1);
          const t = f[p] + cur;
          f[p] = t > cap ? cap : t;
        } else if (known[end] !== BLACK) {
          const p = (end + 1) * W + (j + 1);
          const t = f[p] + cur;
          f[p] = t > cap ? cap : t;
        }
      }
    }
  }
  return f[n * W + k];
}

/**
 * 求解整题。
 * opts: { deadlineMs = 5000, maxSolutions = 2, skipRow, skipCol }
 * 返回 { status, grid, solutions, ms, logicOnly, reason }
 * status: 'solved' | 'multi' | 'contradiction' | 'timeout' | 'invalid'
 *
 * skipRow/skipCol 用于「定位错线索」：忽略某条线再求解，能解通就说明这条线可疑。
 */
export function solvePuzzle(rowClues, colClues, opts = {}) {
  const rows = rowClues.length;
  const cols = colClues.length;
  // 按整条线的合法排布分支的上限。超过它就只能逐格试，而逐格等价于 2^n 枚举，
  // 所以这个值要足够大；配合下面的 weak 判定，超过上限的题会直接快速失败。
  const MASK_BRANCH_CAP = 2000;
  const deadlineMs = opts.deadlineMs || 5000;
  const maxSolutions = opts.maxSolutions || 2;
  const skipRow = opts.skipRow == null ? -1 : opts.skipRow;
  const skipCol = opts.skipCol == null ? -1 : opts.skipCol;
  const t0 = nowMs();

  // 线索本身是否放得下
  for (let r = 0; r < rows; r++) {
    if (spanLength(rowClues[r]) > cols) {
      return { status: 'invalid', grid: null, solutions: 0, ms: 0, reason: `第 ${r + 1} 行线索放不下 ${cols} 格` };
    }
  }
  for (let c = 0; c < cols; c++) {
    if (spanLength(colClues[c]) > rows) {
      return { status: 'invalid', grid: null, solutions: 0, ms: 0, reason: `第 ${c + 1} 列线索放不下 ${rows} 格` };
    }
  }

  // 增量传播：只有被改动格所在的行/列才需要重算。
  // 原来每轮都把全部行列从头扫到不动点，profile 显示 93% 的时间耗在多余的 lineSolve 调用上。
  const colScratch = new Uint8Array(rows);
  const rowOut = new Uint8Array(cols);
  const colOut = new Uint8Array(rows);
  const inRowQ = new Uint8Array(rows);
  const inColQ = new Uint8Array(cols);

  const propagate = (grid) => {
    const rowQ = [];
    const colQ = [];
    inRowQ.fill(0);
    inColQ.fill(0);
    for (let r = 0; r < rows; r++) {
      if (r === skipRow) continue;
      rowQ.push(r);
      inRowQ[r] = 1;
    }
    for (let c = 0; c < cols; c++) {
      if (c === skipCol) continue;
      colQ.push(c);
      inColQ[c] = 1;
    }

    let ticks = 0;
    while (rowQ.length || colQ.length) {
      // 每 32 条线查一次时钟，避免 nowMs 本身成为开销
      if ((++ticks & 31) === 0 && nowMs() - t0 > deadlineMs) return true;

      if (rowQ.length) {
        const r = rowQ.pop();
        inRowQ[r] = 0;
        const line = grid.subarray(r * cols, r * cols + cols);
        const res = lineSolve(cols, rowClues[r], line, rowOut);
        if (!res) return false;
        for (let c = 0; c < cols; c++) {
          if (line[c] !== UNKNOWN || res[c] === UNKNOWN) continue;
          line[c] = res[c];
          if (c !== skipCol && !inColQ[c]) {
            inColQ[c] = 1;
            colQ.push(c);
          }
        }
      } else {
        const c = colQ.pop();
        inColQ[c] = 0;
        for (let r = 0; r < rows; r++) colScratch[r] = grid[r * cols + c];
        const res = lineSolve(rows, colClues[c], colScratch, colOut);
        if (!res) return false;
        for (let r = 0; r < rows; r++) {
          if (colScratch[r] !== UNKNOWN || res[r] === UNKNOWN) continue;
          grid[r * cols + c] = res[r];
          if (r !== skipRow && !inRowQ[r]) {
            inRowQ[r] = 1;
            rowQ.push(r);
          }
        }
      }
    }
    return true;
  };

  const solutions = [];
  let timedOut = false;
  let nodeCount = 0;
  const pickCol = new Uint8Array(rows);

  const search = (grid) => {
    if (solutions.length >= maxSolutions || timedOut) return;
    if (nowMs() - t0 > deadlineMs) {
      timedOut = true;
      return;
    }
    nodeCount++;
    // 挑「合法排布数最少」的一行/一列做分支：比按未知格多少挑准得多，
    // 排布数越少，这一层的分支就越窄。排布数为 0 说明该线已放不下，整枝剪掉。
    let bestType = null;
    let bestIndex = -1;
    let bestPlan = Infinity;
    let bestUnknown = Infinity;

    for (let r = 0; r < rows; r++) {
      if (r === skipRow) continue;
      let unknown = 0;
      for (let c = 0; c < cols; c++) if (grid[r * cols + c] === UNKNOWN) unknown++;
      if (unknown === 0) continue;
      const plan = countLineMasks(cols, rowClues[r], grid.subarray(r * cols, r * cols + cols), bestPlan);
      if (plan === 0) return;
      if (plan < bestPlan || (plan === bestPlan && unknown < bestUnknown)) {
        bestPlan = plan;
        bestUnknown = unknown;
        bestType = 'row';
        bestIndex = r;
      }
    }
    for (let c = 0; c < cols; c++) {
      if (c === skipCol) continue;
      let unknown = 0;
      for (let r = 0; r < rows; r++) if (grid[r * cols + c] === UNKNOWN) unknown++;
      if (unknown === 0) continue;
      for (let r = 0; r < rows; r++) pickCol[r] = grid[r * cols + c];
      const plan = countLineMasks(rows, colClues[c], pickCol, bestPlan);
      if (plan === 0) return;
      if (plan < bestPlan || (plan === bestPlan && unknown < bestUnknown)) {
        bestPlan = plan;
        bestUnknown = unknown;
        bestType = 'col';
        bestIndex = c;
      }
    }
    if (bestType === null) {
      solutions.push(Uint8Array.from(grid));
      return;
    }

    // 读取该线当前已知格与线索
    const isRow = bestType === 'row';
    const len = isRow ? cols : rows;
    const clue = isRow ? rowClues[bestIndex] : colClues[bestIndex];
    const known = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      known[i] = isRow ? grid[bestIndex * cols + i] : grid[i * cols + bestIndex];
    }
    const cellOf = (i) => (isRow ? bestIndex * cols + i : i * cols + bestIndex);

    const masks = enumerateLineMasks(len, clue, known, MASK_BRANCH_CAP + 1);
    if (masks.length === 0) return; // 该线已矛盾（propagate 本应拦截，这里兜底）

    if (masks.length <= MASK_BRANCH_CAP) {
      // 按整条线的合法排布分支：一次施加该线的联合线索，避免逐格试探带来的深层回溯
      for (const mask of masks) {
        const next = Uint8Array.from(grid);
        for (let i = 0; i < len; i++) next[cellOf(i)] = mask[i] ? BLACK : WHITE;
        if (propagate(next)) search(next);
        if (solutions.length >= maxSolutions || timedOut) return;
      }
      return;
    }

    // 线索太弱、合法排布过多：退回逐格黑白二分支
    const cells = [];
    for (let i = 0; i < len; i++) if (known[i] === UNKNOWN) cells.push(cellOf(i));
    for (const idx of cells) {
      for (const value of [BLACK, WHITE]) {
        const next = Uint8Array.from(grid);
        next[idx] = value;
        if (propagate(next)) search(next);
        if (solutions.length >= maxSolutions || timedOut) return;
      }
    }
  };

  const grid = new Uint8Array(rows * cols).fill(UNKNOWN);
  if (!propagate(grid)) {
    return { status: 'contradiction', grid: null, solutions: 0, ms: nowMs() - t0, reason: '行列线索互相矛盾' };
  }

  let unknown = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;

  if (unknown === 0) {
    return { status: 'solved', grid, grids: [grid], solutions: 1, ms: nowMs() - t0, logicOnly: true };
  }

  // 搜索前先估这题的「可搜性」：如果连最紧的一条线都还有海量排布，
  // 那搜索等于大海捞针，直接快速失败比让用户干等更有用。
  // 判据取所有线里的最小值，所以只要有一条线够紧就不会误拦。
  const weakPlanLimit = opts.weakPlanLimit == null ? 20000 : opts.weakPlanLimit;
  if (weakPlanLimit > 0) {
    let minPlan = Infinity;
    for (let r = 0; r < rows && minPlan > 1; r++) {
      if (r === skipRow) continue;
      const plan = countLineMasks(cols, rowClues[r], grid.subarray(r * cols, r * cols + cols), weakPlanLimit + 1);
      if (plan === 0) {
        return { status: 'contradiction', grid: null, grids: [], solutions: 0, ms: nowMs() - t0, reason: '第 ' + (r + 1) + ' 行已经放不下' };
      }
      if (plan < minPlan) minPlan = plan;
    }
    for (let c = 0; c < cols && minPlan > 1; c++) {
      if (c === skipCol) continue;
      for (let r = 0; r < rows; r++) pickCol[r] = grid[r * cols + c];
      const plan = countLineMasks(rows, colClues[c], pickCol, weakPlanLimit + 1);
      if (plan === 0) {
        return { status: 'contradiction', grid: null, grids: [], solutions: 0, ms: nowMs() - t0, reason: '第 ' + (c + 1) + ' 列已经放不下' };
      }
      if (plan < minPlan) minPlan = plan;
    }
    if (minPlan > weakPlanLimit) {
      return {
        status: 'weak',
        grid,
        grids: [],
        solutions: 0,
        ms: nowMs() - t0,
        reason: `线索太弱：最紧的一条线仍有 ${minPlan > weakPlanLimit ? weakPlanLimit + '+' : minPlan} 种排布，靠搜索解不现实`
      };
    }
    if (NG_DEBUG) console.log('[ng] minPlan', minPlan);
  }

  search(grid);

  if (NG_DEBUG) console.log('[ng] nodes', nodeCount, 'solutions', solutions.length, 'timedOut', timedOut);

  if (timedOut && !solutions.length) {
    return { status: 'timeout', grid, grids: [], solutions: 0, ms: nowMs() - t0, reason: '搜索超时，题目可能多解且约束太弱' };
  }
  if (!solutions.length) {
    return { status: 'contradiction', grid: null, grids: [], solutions: 0, ms: nowMs() - t0, reason: '行列线索互相矛盾' };
  }
  return {
    status: solutions.length > 1 ? 'multi' : 'solved',
    grid: solutions[0],
    grids: solutions,
    solutions: solutions.length,
    ms: nowMs() - t0,
    logicOnly: false
  };
}

/**
 * 错线索定位：逐条忽略某一行/列再求解。能解通说明「去掉这条就自洽」，
 * 因此这条线索多半是识别错了。返回 [{ type:'row'|'col', index }]。
 */
export function diagnose(rowClues, colClues, opts = {}) {
  const out = [];
  const base = solvePuzzle(rowClues, colClues, { ...opts, maxSolutions: 1 });
  if (base.status !== 'contradiction' && base.status !== 'invalid') return out;

  for (let r = 0; r < rowClues.length; r++) {
    const res = solvePuzzle(rowClues, colClues, { ...opts, maxSolutions: 1, skipRow: r });
    if (res.status === 'solved' || res.status === 'multi') out.push({ type: 'row', index: r });
  }
  for (let c = 0; c < colClues.length; c++) {
    const res = solvePuzzle(rowClues, colClues, { ...opts, maxSolutions: 1, skipCol: c });
    if (res.status === 'solved' || res.status === 'multi') out.push({ type: 'col', index: c });
  }
  return out;
}

/**
 * 忽略某条线后求解，反推该线「应该」是什么线索——给错线索一个修正候选。
 *
 * 注意：忽略一列后题目往往欠约束、出现多解，此时该列的取值并不唯一，
 * 直接从第一个解反推会给出似是而非的答案。所以这里取多个解做逐格比对，
 * 只有该线在所有解里都一致时才返回，否则返回 null（页面提示手动核对）。
 */
export function suggestClue(rowClues, colClues, type, index, opts = {}) {
  const base = { ...opts, maxSolutions: 6, deadlineMs: opts.deadlineMs || 2000 };
  const res = type === 'row'
    ? solvePuzzle(rowClues, colClues, { ...base, skipRow: index })
    : solvePuzzle(rowClues, colClues, { ...base, skipCol: index });
  if ((res.status !== 'solved' && res.status !== 'multi') || !res.grids || !res.grids.length) return null;

  const grids = res.grids;
  if (grids.length > 1) {
    // 该线必须逐一格相同，否则说明这一个解不可信
    for (let i = 0; i < grids.length; i++) {
      for (let j = i + 1; j < grids.length; j++) {
        const a = grids[i];
        const b = grids[j];
        const n = type === 'row' ? colClues.length : rowClues.length;
        for (let t = 0; t < n; t++) {
          const va = type === 'row' ? a[index * n + t] : a[t * n + index];
          const vb = type === 'row' ? b[index * n + t] : b[t * n + index];
          if (va !== vb) return null;
        }
      }
    }
  }

  const { rowClues: rc, colClues: cc } = cluesFromGrid(grids[0], rowClues.length, colClues.length);
  return type === 'row' ? rc[index] : cc[index];
}
