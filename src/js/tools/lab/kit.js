/**
 * 小玩意系列（压缩 / 抠图 / 梗图 / 像素画）共用的一层
 *
 * 四个页面都要走同一条路：拿一张本地图片 → 画进 canvas → 导出文件。
 * 解码、等比缩放、棋盘格、导出各写一份很容易跑偏（有的页面没处理 EXIF 方向，
 * 有的页面导出的 PNG 是半透明黑底），所以统一收在这里。
 *
 * 约定：本文件不碰任何页面的 DOM，拿到的元素由调用方传进来。
 */

import { downloadBlob, toastLazy } from '../../core/dom.js';

/** 统一提示条：小工具页面都很短，不需要每页各写一份 */
export function toast(msg, isError) {
  toastLazy(msg, isError, 2600);
}

/** 图片文件的扩展名白名单，给 bindFilePicker 的 exts 用 */
export const IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'];

/**
 * 校验图片文件，返回给用户看的错误文案；没问题返回空串。
 * 不看 MIME：有些系统上拖进来的 png 是空 type。
 */
export function imageError(file) {
  if (!file) return '没有拿到文件';
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!IMG_EXT.includes(ext)) return `不支持 .${ext} 文件，请用 png / jpg / webp`;
  return '';
}

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败，换一张试试'));
    img.src = url;
  });
}

/**
 * 解码本地图片。优先 createImageBitmap（快，且会把 EXIF 方向转正），
 * 不支持时退回 <img>。返回的对象只保证有 width / height，能直接喂给 drawImage。
 */
export async function decodeImage(file) {
  const err = imageError(file);
  if (err) throw new Error(err);
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (e) {
      /* Safari 早期版本不认这个选项，往下走 <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await loadImg(url);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

/** 等比缩到最长边不超过 maxEdge；maxEdge 为 0 / 不传表示不缩放 */
export function fitBox(w, h, maxEdge) {
  if (!maxEdge || (w <= maxEdge && h <= maxEdge)) return { w, h };
  const k = maxEdge / Math.max(w, h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** 建一个离屏 canvas，尺寸按 CSS 像素给，backing store 按 dpr 放大 */
export function makeCanvas(w, h, dpr = 1) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * dpr));
  c.height = Math.max(1, Math.round(h * dpr));
  return c;
}

/** 把图片按 cover / contain 画满一块区域，返回实际绘制尺寸 */
export function drawFit(ctx, img, w, h, mode = 'contain') {
  const iw = img.width || img.naturalWidth;
  const ih = img.height || img.naturalHeight;
  const k = mode === 'cover'
    ? Math.max(w / iw, h / ih)
    : Math.min(w / iw, h / ih);
  const dw = iw * k;
  const dh = ih * k;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  return { w: dw, h: dh };
}

/** 透明底预览用的灰白棋盘格；页面上凡是「透明」的地方都铺它，否则看着像白底 */
export function checker(ctx, w, h, cell = 10) {
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      ctx.fillStyle = (x + y) % 2 ? '#e9ecf2' : '#f7f8fa';
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
}

/** canvas → Blob；老浏览器退回 dataURL 再转 */
export function canvasBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('导出失败，图可能太大'))), type, quality);
      return;
    }
    try {
      const url = canvas.toDataURL(type, quality);
      const bin = atob(url.split(',')[1]);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      resolve(new Blob([arr], { type }));
    } catch (e) {
      reject(e);
    }
  });
}

/** 把 canvas 存成文件，扩展名跟着 type 走 */
export async function saveCanvas(canvas, baseName, type = 'image/png', quality) {
  const blob = await canvasBlob(canvas, type, quality);
  const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png';
  downloadBlob(blob, `${baseName}.${ext}`);
  return blob;
}

/** 浏览器支持哪些导出格式：webp 在 Safari 14 之前只能存成 png，得先问一句 */
export function supportsType(type) {
  const c = document.createElement('canvas');
  c.width = c.height = 2;
  return c.toDataURL(type).startsWith(`data:${type}`);
}

/** 从 FileReader 拿剪贴板 / 拖拽里的图片，统一成 File */
export async function fileFromBlob(blob, name = 'image.png') {
  if (!blob) return null;
  if (blob instanceof File) return blob;
  return new File([blob], name, { type: blob.type || 'image/png' });
}