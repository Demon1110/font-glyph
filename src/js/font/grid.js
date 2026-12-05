/**
 * 灰度格：所有「把一块墨迹变成 32×32」的路径都归这里
 *
 * 站里原来有三份实现：轮廓光栅化自己缩一次、canvas 用 drawImage 缩一次、截图查字又手写一次。
 * 三处口径必须一致（不然 DNA 指纹、反混淆、截图查字的分数互相不可比），所以收成一份：
 *
 *   1. inkBox()     在灰度上找墨迹外接框
 *   2. resample32() 裁框 → 等比缩放居中 → 面积平均（不是双线性，缩小时等于对覆盖率做积分）
 *   3. 三个入口     gridFromImageData（截图）/ gridFromSource（DOM 图片或画布）/ gridFromCanvas（字体渲染）
 *
 * 值域统一是 0–255 的「墨迹覆盖度」：0 是纯背景，255 是实心笔画。
 */

export const GRID_OUT = 32;
const DIM = GRID_OUT * GRID_OUT;

/**
 * 墨迹外接框。thr 与输入同值域（0–255）。
 * @returns {{x0:number,y0:number,x1:number,y1:number}|null} 全空返回 null
 */
export function inkBox(src, w, h, thr = 30) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (src[row + x] > thr) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/**
 * 任意灰度源 → 32×32。
 *
 * box 传 null 表示源图已经裁好并居中（轮廓光栅化那条路就是这样），只做面积平均；
 * 传 true 表示自动找墨迹框；也可以直接给 inkBox() 的结果复用。
 *
 * @param {ArrayLike<number>} src 0–255
 * @returns {Uint8Array|null} 1024 长度；没有墨返回 null
 */
export function resample32(src, w, h, box = true) {
  const b = box === true ? inkBox(src, w, h) : box;
  if (box === true && !b) return null;

  const x0 = b ? b.x0 : 0;
  const y0 = b ? b.y0 : 0;
  const bw = b ? b.x1 - b.x0 + 1 : w;
  const bh = b ? b.y1 - b.y0 + 1 : h;
  if (!(bw > 0) || !(bh > 0)) return null;

  const s = GRID_OUT / Math.max(bw, bh);
  const dw = Math.max(1, bw * s);
  const dh = Math.max(1, bh * s);
  const ox = (GRID_OUT - dw) / 2;
  const oy = (GRID_OUT - dh) / 2;

  const out = new Uint8Array(DIM);
  // 目标格每一格反查它覆盖到的源像素范围，逐格求均值
  for (let gy = 0; gy < GRID_OUT; gy++) {
    const fy0 = Math.max(oy + gy, oy);
    const fy1 = Math.min(oy + gy + 1, oy + dh);
    if (fy1 <= fy0) continue;
    const sy0 = y0 + (fy0 - oy) / s;
    const sy1 = y0 + (fy1 - oy) / s;
    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(h - 1, Math.ceil(sy1) - 1);

    for (let gx = 0; gx < GRID_OUT; gx++) {
      const fx0 = Math.max(ox + gx, ox);
      const fx1 = Math.min(ox + gx + 1, ox + dw);
      if (fx1 <= fx0) continue;
      const sx0 = x0 + (fx0 - ox) / s;
      const sx1 = x0 + (fx1 - ox) / s;
      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(w - 1, Math.ceil(sx1) - 1);

      let sum = 0; let n = 0;
      for (let yy = iy0; yy <= iy1; yy++) {
        const row = yy * w;
        for (let xx = ix0; xx <= ix1; xx++) { sum += src[row + xx]; n++; }
      }
      if (n) {
        const v = Math.round(sum / n);
        out[gy * GRID_OUT + gx] = v > 255 ? 255 : v;
      }
    }
  }
  return out;
}

/**
 * 截图 / 图片 → 32×32。
 *
 * 「墨」= alpha × 暗度，所以纯黑字透明底、黑字白底、白字黑底（开 invert）三种截图都能直接用，
 * 不需要调用方先做二值化。
 *
 * @param {Uint8ClampedArray|Uint8Array} data RGBA
 * @param {object} [opts]
 * @param {boolean} [opts.invert] 浅色字配深底时打开
 * @param {number} [opts.threshold] 判定为墨迹的阈值 0–1
 */
export function gridFromImageData(data, w, h, opts = {}) {
  const invert = !!opts.invert;
  const thr = (opts.threshold == null ? 0.12 : opts.threshold) * 255;
  const gray = new Float32Array(w * h);

  for (let i = 0, p = 0; p < w * h; i += 4, p++) {
    const a = data[i + 3] / 255;
    // 亮度用 Rec.601，够用且比 709 更贴近人眼对细笔画的判断
    const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
    gray[p] = a * (invert ? lum : 1 - lum) * 255;
  }

  const box = inkBox(gray, w, h, thr);
  if (!box) return null;
  return resample32(gray, w, h, box);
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

/**
 * 字体渲染用的小画布 → 格子。取 alpha 当墨，裁框后归一化。
 * 画布由调用方复用（见 createGlyphRasterizer），这里只管读像素。
 *
 * @param {{canvas:any, read:()=>Uint8ClampedArray}} surface
 * @param {number} [size] 画布边长
 * @param {number} [alphaThr] 判定为墨的 alpha 阈值 0–255
 */
export function gridFromCanvas(surface, size = 64, alphaThr = 40) {
  const img = surface.read();
  const gray = new Float32Array(size * size);
  for (let i = 0; i < gray.length; i++) gray[i] = img[i * 4 + 3];
  const box = inkBox(gray, size, size, alphaThr);
  if (!box) return null;
  return resample32(gray, size, size, box);
}