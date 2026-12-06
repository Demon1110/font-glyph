/**
 * 像素画编辑器
 *
 * 数据就是一条字符串数组：cells[y * n + x] 存颜色，空串表示透明。
 * 撤销栈每次操作前存一份 slice()，16×16 不过 256 个引用，存 80 步也没压力。
 *
 * 画布按 CSS 像素画、backing store 乘 dpr；格线只在格子够大时画，
 * 64×64 时 7.5px 的格子上再压线就只剩线了。
 */

import { $ } from '../../core/dom.js';
import { createStore, localPersist } from '../../core/signal.js';
import { bindAll } from '../../core/bind.js';
import { saveCanvas, toast, checker } from './kit.js';

const BOARD = 480;          // 画布 CSS 边长
const MAX_HISTORY = 80;
const PALETTE = [
  '#1b1f27', '#ffffff', '#7f8c9b', '#c3cbd6',
  '#dc2626', '#ea580c', '#f59e0b', '#16a34a',
  '#0d9488', '#2563eb', '#4c5cf5', '#7c3aed',
  '#db2777', '#a16207', '#0f172a', '#f1f5f9'
];

const store = createStore(
  { tool: 'pen', grid: 16, lines: true, scale: 8 },
  { persist: localPersist('lab:pixel:v1'), version: 1 }
);

const canvas = $('px');
const ctx = canvas.getContext('2d');
const dpr = Math.min(2, window.devicePixelRatio || 1);
canvas.width = BOARD * dpr;
canvas.height = BOARD * dpr;
canvas.style.width = BOARD + 'px';
canvas.style.height = BOARD + 'px';

let n = store.get('grid');
let cells = new Array(n * n).fill('');
let color = '#1b1f27';
let drawing = false;
let last = null;
const history = [];
const future = [];

/* ---------- 绘制 ---------- */

function cellSize() {
  return BOARD / n;
}

function redraw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, BOARD, BOARD);
  checker(ctx, BOARD, BOARD, 8);

  const cs = cellSize();
  // 覆盖半像素，避免相邻格子之间透出细细的棋盘缝
  const fix = cs >= 10 ? 0.5 : 1;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const c = cells[y * n + x];
      if (!c) continue;
      ctx.fillStyle = c;
      ctx.fillRect(x * cs, y * cs, cs + fix, cs + fix);
    }
  }

  if (store.get('lines') && cs >= 8) {
    ctx.strokeStyle = 'rgba(27,31,39,.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < n; i++) {
      ctx.moveTo(Math.round(i * cs) + 0.5, 0);
      ctx.lineTo(Math.round(i * cs) + 0.5, BOARD);
      ctx.moveTo(0, Math.round(i * cs) + 0.5);
      ctx.lineTo(BOARD, Math.round(i * cs) + 0.5);
    }
    ctx.stroke();
  }

  $('pxHint').textContent = `${n} × ${n} · 已画 ${cells.filter(Boolean).length} 格`;
  $('exportHint').textContent = `导出 ${n * store.get('scale')} × ${n * store.get('scale')} px`;
}

/* ---------- 历史 ---------- */

function snapshot() {
  history.push(cells.slice());
  if (history.length > MAX_HISTORY) history.shift();
  future.length = 0;
  syncHistory();
}

function syncHistory() {
  $('undoBtn').disabled = !history.length;
  $('redoBtn').disabled = !future.length;
}

$('undoBtn').addEventListener('click', () => {
  if (!history.length) return;
  future.push(cells.slice());
  cells = history.pop();
  redraw();
  syncHistory();
});

$('redoBtn').addEventListener('click', () => {
  if (!future.length) return;
  history.push(cells.slice());
  cells = future.pop();
  redraw();
  syncHistory();
});

/* ---------- 编辑 ---------- */

function idxOf(e) {
  const r = canvas.getBoundingClientRect();
  const cs = r.width / n;
  const x = Math.floor((e.clientX - r.left) / cs);
  const y = Math.floor((e.clientY - r.top) / cs);
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  return { x, y };
}

function setCell(x, y, v) {
  const i = y * n + x;
  if (cells[i] === v) return false;
  cells[i] = v;
  return true;
}

function line(x0, y0, x1, y1, v) {
  // Bresenham：鼠标移动事件是离散的，不补点会画成虚线
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (let guard = 0; guard < 4096; guard++) {
    setCell(x0, y0, v);
    if (x0 === x1 && y0 === y1) break;
    const e2 = err * 2;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
}

function flood(x, y) {
  const from = cells[y * n + x];
  if (from === color) return;
  const stack = [[x, y]];
  let guard = n * n * 4;
  while (stack.length && guard-- > 0) {
    const [cx, cy] = stack.pop();
    if (cx < 0 || cy < 0 || cx >= n || cy >= n) continue;
    const i = cy * n + cx;
    if (cells[i] !== from) continue;
    cells[i] = color;
    stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
  }
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  const p = idxOf(e);
  if (!p) return;
  canvas.setPointerCapture(e.pointerId);
  const tool = store.get('tool');
  const pickMode = e.button === 2 || e.altKey || tool === 'pick';

  if (pickMode) {
    const c = cells[p.y * n + p.x];
    if (c) {
      color = c;
      $('colorInput').value = c;
      $('colorHint').textContent = c;
      toast('吸到 ' + c);
    }
    return;
  }

  snapshot();
  drawing = true;
  last = p;
  if (tool === 'fill') {
    flood(p.x, p.y);
  } else {
    setCell(p.x, p.y, tool === 'eraser' ? '' : color);
  }
  redraw();
});

canvas.addEventListener('pointermove', (e) => {
  if (!drawing) return;
  const p = idxOf(e);
  if (!p) return;
  const tool = store.get('tool');
  const v = tool === 'eraser' ? '' : color;
  if (last && (last.x !== p.x || last.y !== p.y)) {
    line(last.x, last.y, p.x, p.y, v);
  } else {
    setCell(p.x, p.y, v);
  }
  last = p;
  redraw();
});

const stopDraw = () => { drawing = false; last = null; };
canvas.addEventListener('pointerup', stopDraw);
canvas.addEventListener('pointercancel', stopDraw);

/* ---------- 调色板 ---------- */

const paletteEl = $('palette');
paletteEl.innerHTML = PALETTE.map((c) =>
  `<button class="lab-swatch" type="button" data-c="${c}" title="${c}" style="--c:${c}"></button>`
).join('');

function markSwatch() {
  paletteEl.querySelectorAll('.lab-swatch').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.c.toLowerCase() === color.toLowerCase());
  });
  $('colorHint').textContent = color;
}

paletteEl.addEventListener('click', (e) => {
  const b = e.target.closest('[data-c]');
  if (!b) return;
  color = b.dataset.c;
  $('colorInput').value = color;
  markSwatch();
});

$('colorInput').addEventListener('input', (e) => {
  color = e.target.value;
  markSwatch();
});

/* ---------- 清空 / 导出 ---------- */

$('clearBtn').addEventListener('click', () => {
  if (!cells.some(Boolean)) return;
  snapshot();
  cells = new Array(n * n).fill('');
  redraw();
  toast('已清空，可以撤销');
});

$('saveBtn').addEventListener('click', async () => {
  const scale = store.get('scale');
  const size = n * scale;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const c = off.getContext('2d');
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = cells[y * n + x];
      if (!v) continue;
      c.fillStyle = v;
      c.fillRect(x * scale, y * scale, scale, scale);
    }
  }
  try {
    await saveCanvas(off, `pixel-${n}x${n}`, 'image/png');
    toast(`已导出 ${size} × ${size}`);
  } catch (e) {
    toast(e.message || '导出失败', true);
  }
});

/* ---------- 设置 ---------- */

bindAll(document, store, {
  onChange(key) {
    if (key === 'grid') {
      const next = store.get('grid');
      if (next === n) return;
      n = next;
      cells = new Array(n * n).fill('');
      history.length = 0;
      future.length = 0;
      syncHistory();
      redraw();
    } else if (key === 'scale') {
      redraw();
    } else {
      redraw();
    }
  }
});

markSwatch();
redraw();
syncHistory();