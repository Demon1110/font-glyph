/**
 * 字体来源（纯加载层）
 *
 * 内置字体库、本机字体、拖进来的文件，最终都归一成 { font, buffer, label, sub }。
 * 这一层只跟字节和 opentype 打交道，不碰页面 DOM——选择弹窗在 ui/local-font-picker.js，
 * 页面怎么把这些接起来在 tools/page-kit.js。
 */

import { unwrapTtc, readFontMeta } from './fontkit.js';
import { SITE_ROOT } from '../core/paths.js';
import { size } from '../core/dom.js';

export const OK_EXT = ['ttf', 'otf', 'woff', 'ttc', 'otc'];

/** 字体格式判断，给体检报告用 */
export function fmtOf(buffer) {
  const dv = new DataView(buffer);
  if (dv.byteLength < 12) return '未知';
  const tag = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (tag === 'ttcf') return 'TTC 字体集合';
  if (tag === 'OTTO') return 'OpenType · CFF 三次曲线';
  if (tag === 'wOFF') return 'WOFF 网页字体';
  if (tag === 'wOF2') return 'WOFF2 网页字体';
  if (tag === 'true' || tag === 0x00010000) return 'TrueType · 二次曲线';
  return `未知（${tag}）`;
}

export async function loadLibrary() {
  const res = await fetch(`${SITE_ROOT}fonts/fonts.json`);
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export function findFont(data, value) {
  return (data.fonts || []).find((f) => f.path === value || f.file === value || f.name === value) || null;
}

/** 带进度地取二进制。空闲超过 idle 毫秒就中断，交给调用方换下一个地址 */
export async function fetchBuffer(url, onProgress, { idle = 20000 } = {}) {
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), idle);
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), idle); };
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0);
    if (!res.body || !onProgress || !total) return await res.arrayBuffer();

    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bump();
      chunks.push(value);
      got += value.length;
      onProgress(got / total);
    }
    const out = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out.buffer;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('下载卡住了，换下一个地址');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 统一入口：拿到 buffer 后拆 TTC、解析、留一份原始字节 */
export async function makeFont(buffer, label, sub) {
  let buf = buffer;
  let note = '';
  const ttc = unwrapTtc(buffer, label || '');
  if (ttc) {
    buf = ttc.buffer;
    note = `TTC 第 ${ttc.index + 1}/${ttc.total} 个字面${ttc.name ? `「${ttc.name}」` : ''}`;
  }
  const font = opentype.parse(buf);
  const cmap = font.tables.cmap && font.tables.cmap.glyphIndexMap;
  // 只想知道「有没有」，for...in 遇到第一个键就停，不必先铺一张键数组
  let hasChar = false;
  if (cmap && typeof cmap === 'object') {
    for (const key in cmap) { void key; hasChar = true; break; }
  }
  if (!hasChar) throw new Error('这个字体没有字符映射表（cmap 为空）');
  return { font, buffer: buf, label: label || '未命名字体', sub: sub || '', note };
}

export async function readUpload(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!OK_EXT.includes(ext)) {
    throw new Error(ext === 'woff2' ? 'WOFF2 需要 brotli 解压，请先另存为 ttf / otf / woff' : `不支持 .${ext} 文件`);
  }
  const buffer = await file.arrayBuffer();
  return makeFont(buffer, file.name.replace(/\.[^.]+$/, ''), `${file.name} · ${size(file.size)}`);
}

/** 本机字体：先取列表（带中文名），选中后再取 blob 解析 */
export async function listLocalFonts() {
  if (typeof window.queryLocalFonts !== 'function') {
    throw new Error('当前浏览器不支持读取本机字体（需 Chrome / Edge 103+ 并允许授权）');
  }
  const all = await window.queryLocalFonts();
  const seen = new Map();
  for (const f of all) {
    const key = `${f.postscriptName}__${f.style}`;
    if (!seen.has(key)) seen.set(key, f);
  }
  const list = [...seen.values()];
  // 中文名读 name 表，失败就退回家族名
  await Promise.all(list.map(async (f) => {
    try {
      const meta = await readFontMeta(f);
      f._zh = meta.zh;
      f._cjk = meta.cjk;
    } catch (e) { f._zh = ''; f._cjk = false; }
  }));
  list.sort((a, b) => (a._zh || a.family).localeCompare(b._zh || b.family, 'zh-Hans-CN'));
  return list;
}

export async function readLocalFont(f) {
  const blob = await f.blob();
  const buffer = await blob.arrayBuffer();
  const label = f._zh || f.family;
  return makeFont(buffer, label, `${f.family} · ${f.style || 'Regular'} · ${size(buffer.byteLength)}`);
}