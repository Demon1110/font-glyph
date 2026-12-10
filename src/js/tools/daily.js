/**
 * 今日十字页
 *
 * 数据由 GitHub Actions 每天生成（data/daily/latest.json）：从指定字体里
 * 按日期抽 10 个常用汉字。这一页只做一件事——把 10 个字用该字体画出来，
 * 除此之外什么都不显示。
 *
 * 页面里没有 canvas：字先画在离屏画布上，导出成 400px 的 PNG，再以 <img>
 * 落地。这样右键就能「图片另存为」，也可以直接抓图拿走，不用再截图去掉白边。
 *
 * 画法没有走 opentype 的 path.draw()，自己遍历命令填一遍：opentype 的 draw
 * 受 Path.fill / Path.stroke 两个属性控制，取值随调用方式变，这里要的是
 * 确定性的实心填充，几行手写更稳。
 */

import { SITE_ROOT } from '../core/paths.js';
import { fetchBuffer, findFont, loadLibrary, makeFont } from '../font/source.js';

const SIDE = 400;          // 导出 PNG 的边长（像素），比显示尺寸大，放大和另存都清楚
const PAD = 0.08;          // 四周留白占比
const FREE = 1000;         // 先把字放大到 em=1000 再算包围盒，避免各字体单位不同

const root = document.getElementById('daily');
const empty = document.getElementById('dailyEmpty');

/** 把 opentype 的路径命令铺到 ctx 上（字体坐标已是 y 向下） */
function trace(ctx, path) {
  for (const c of path.commands) {
    if (c.type === 'M') ctx.moveTo(c.x, c.y);
    else if (c.type === 'L') ctx.lineTo(c.x, c.y);
    else if (c.type === 'C') ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.type === 'Q') ctx.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
    else if (c.type === 'Z') ctx.closePath();
  }
}

/** 开一块离屏画布：优先 OffscreenCanvas，Safari 老版本退回游离的 canvas 元素 */
function makeSurface() {
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(SIDE, SIDE);
  }
  const el = document.createElement('canvas');
  el.width = SIDE;
  el.height = SIDE;
  return el;   // 从不插进文档，所以页面上不会出现 canvas 元素
}

function toPng(surface) {
  if (typeof surface.convertToBlob === 'function') {
    return surface.convertToBlob({ type: 'image/png' });
  }
  return new Promise((resolve) => surface.toBlob(resolve, 'image/png'));
}

/**
 * 按字形实际包围盒等比缩放居中，而不是按字号硬塞——小篆和楷体的字面高度
 * 差很多，按包围盒归一之后十个格子看起来才一样大。
 */
async function glyphPng(font, ch) {
  const surface = makeSurface();
  const ctx = surface.getContext('2d');

  const glyph = font.charToGlyph(ch);
  if (glyph && glyph.index !== 0) {
    const path = glyph.getPath(0, 0, FREE);
    const bb = path.getBoundingBox();
    const w = Math.max(bb.x2 - bb.x1, 1);
    const h = Math.max(bb.y2 - bb.y1, 1);
    const inner = SIDE * (1 - PAD * 2);
    const s = Math.min(inner / w, inner / h);

    ctx.save();
    ctx.translate((SIDE - w * s) / 2 - bb.x1 * s, (SIDE - h * s) / 2 - bb.y1 * s);
    ctx.scale(s, s);
    ctx.beginPath();
    trace(ctx, path);
    ctx.fillStyle = '#111';
    ctx.fill('nonzero');
    ctx.restore();
  }

  const blob = await toPng(surface);
  // 字库里查不到这个字时导出的是一张全透明的图，格子空着，不挂坏图
  return blob ? URL.createObjectURL(blob) : '';
}

async function main() {
  // ?date=2026-12-12 看某一天，不带就用最新那份
  const want = (new URLSearchParams(location.search).get('date') || '').trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(want) ? want : '';
  const file = date ? `${date}.json` : 'latest.json';

  const res = await fetch(`${SITE_ROOT}data/daily/${file}`, { cache: 'no-cache' });
  if (!res.ok) {
    // 指定的那天还没生成过，说清楚是哪天，别让人以为是整站坏了
    if (date && empty) empty.textContent = `${date} 这天没有抽字`;
    throw new Error(`取字数据 ${res.status}（${file}）`);
  }
  const data = await res.json();

  const chars = Array.isArray(data && data.chars) ? data.chars.filter(Boolean) : [];
  if (!chars.length) throw new Error('数据里没有字');

  const entry = findFont(await loadLibrary(), data.font || '');
  if (!entry) throw new Error(`字库里没有「${data.font}」`);

  const { font } = await makeFont(await fetchBuffer(entry.path), entry.name);

  const cells = chars.map((ch) => {
    const cell = document.createElement('div');
    cell.className = 'cell';

    const stack = document.createElement('div');
    stack.className = 'stack';

    const img = document.createElement('img');
    img.alt = ch;
    img.draggable = false;

    const label = document.createElement('span');
    label.textContent = ch;

    stack.append(img, label);
    cell.append(stack);
    return { cell, img, ch };
  });

  root.replaceChildren(...cells.map((c) => c.cell));

  // 逐张导出，顺序稳定：先铺好十个格子，图到一张换一张
  for (const { img, ch } of cells) {
    img.src = await glyphPng(font, ch);
  }

  document.title = `今日十字 · ${data.date || ''}`.trim();
}

main().catch((e) => {
  console.warn('[daily]', e && e.message ? e.message : e);
  if (empty) empty.hidden = false;
});