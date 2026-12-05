/**
 * 图片 → 32×32 灰度格
 *
 * 和 rasterize.js 出来的格子同一口径（0–255 的墨迹覆盖度），这样图片就能直接和
 * 字体字形、参考字体渲染出来的候选丢进同一套比对里：
 *   - 裁到墨迹外接框
 *   - 等比缩放居中，长边占满 32
 *   - 面积平均（不是双线性），缩小时等于给抗锯齿做了正确的积分
 *
 * 「墨」怎么算：alpha × 暗度。纯黑字 + 透明底、黑字白底、白字黑底（开反色）三种截图
 * 都能覆盖，不需要调用方先做二值化。
 */

export const GRID_OUT = 32;

/**
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素
 * @param {number} w
 * @param {number} h
 * @param {object} [opts]
 * @param {boolean} [opts.invert] 白/浅色字配深底时打开
 * @param {number} [opts.threshold] 判定为墨迹的阈值 0–1
 * @returns {Uint8Array|null} 1024 长度；整张图没有墨就返回 null
 */
export function gridFromImageData(data, w, h, opts = {}) {
  const invert = !!opts.invert;
  const thr = opts.threshold == null ? 0.12 : opts.threshold;
  const ink = new Float32Array(w * h);

  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = data[i + 3] / 255;
      // 亮度用 Rec.601，够用且比 709 更贴近人眼对细笔画的判断
      const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
      const v = a * (invert ? lum : 1 - lum);
      ink[y * w + x] = v;
      if (v > thr) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;

  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const s = GRID_OUT / Math.max(bw, bh);
  const dw = Math.max(1, bw * s);
  const dh = Math.max(1, bh * s);
  const ox = (GRID_OUT - dw) / 2;
  const oy = (GRID_OUT - dh) / 2;

  const out = new Uint8Array(GRID_OUT * GRID_OUT);
  // 目标格每一格反查它覆盖到的源像素范围，逐格求均值
  for (let gy = 0; gy < GRID_OUT; gy++) {
    const sy0 = oy + gy;
    const sy1 = sy0 + 1;
    if (sy1 <= oy || sy0 >= oy + dh) continue;
    const fy0 = Math.max(sy0, oy);
    const fy1 = Math.min(sy1, oy + dh);
    const srcY0 = y0 + (fy0 - oy) / s;
    const srcY1 = y0 + (fy1 - oy) / s;
    const iy0 = Math.max(0, Math.floor(srcY0));
    const iy1 = Math.min(h - 1, Math.ceil(srcY1) - 1);
    for (let gx = 0; gx < GRID_OUT; gx++) {
      const sx0 = ox + gx;
      const sx1 = sx0 + 1;
      if (sx1 <= ox || sx0 >= ox + dw) continue;
      const fx0 = Math.max(sx0, ox);
      const fx1 = Math.min(sx1, ox + dw);
      const srcX0 = x0 + (fx0 - ox) / s;
      const srcX1 = x0 + (fx1 - ox) / s;
      const ix0 = Math.max(0, Math.floor(srcX0));
      const ix1 = Math.min(w - 1, Math.ceil(srcX1) - 1);
      let sum = 0; let n = 0;
      for (let yy = iy0; yy <= iy1; yy++) {
        for (let xx = ix0; xx <= ix1; xx++) { sum += ink[yy * w + xx]; n++; }
      }
      if (n) out[gy * GRID_OUT + gx] = Math.min(255, Math.round((sum / n) * 255));
    }
  }
  return out;
}

/** 画布 / 图片元素 → 格子。传 ImageBitmap / HTMLCanvasElement / HTMLImageElement / ImageData 都行 */
export function gridFromSource(src, opts = {}) {
  const w = src.naturalWidth || src.videoWidth || src.width;
  const h = src.naturalHeight || src.videoHeight || src.height;
  if (!w || !h) return null;
  if (typeof ImageData !== 'undefined' && src instanceof ImageData) {
    return gridFromImageData(src.data, src.width, src.height, opts);
  }
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  return gridFromImageData(ctx.getImageData(0, 0, w, h).data, w, h, opts);
}