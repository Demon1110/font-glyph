/**
 * 笔顺描红
 *
 * 一次只练一个字：底字给出待写笔画，用户按住写一笔，松手判定。
 * 判定拿 hanzi-writer 数据里的 medians（标准笔画中心线）比对：
 *   贴合度 —— 用户轨迹上的点到中心线的平均距离
 *   完整度 —— 中心线上有多少位置被用户轨迹盖住
 * 两项加权就是这一笔的分数，及格才往下走。
 *
 * 画的坐标体系：数据是 1024 见方、y 轴朝上、基线在 900，
 * 落笔时把屏幕坐标反算回这个体系再比对，缩放不影响判分。
 */

import { $ } from '../../core/dom.js';
import { createStore, localPersist } from '../../core/signal.js';
import { bindAll } from '../../core/bind.js';
import { toast } from './kit.js';

const DATA_BASE = 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/';
const VIEW = 1024;      // 数据坐标系边长
const BASELINE = 900;   // 数据里字形的基线
const PASS = 55;        // 及格线
const POOL = '永字八法天地人和山川日月风雨花木水火土上下中左右大小多少春夏秋冬'.split('');

const canvas = $('pad');
const ctx = canvas.getContext('2d');
const dpr = Math.min(2, window.devicePixelRatio || 1);
const W = canvas.width;                 // CSS 像素边长（属性里写的就是 440）
canvas.width = W * dpr;
canvas.height = W * dpr;
canvas.style.width = W + 'px';
canvas.style.height = W + 'px';
const scale = W / VIEW;

const store = createStore(
  { mode: 'trace', guide: 'on' },
  { persist: localPersist('lab:stroke:v1'), version: 1 }
);

const state = {
  ch: '',
  data: null,        // { strokes: string[], medians: number[][][] }
  done: 0,
  scores: [],
  ink: [],           // 已通过的用户笔迹（屏幕坐标）
  drawing: null,     // 正在写的这一笔
  timer: 0,
  chars: 0
};

/* ---------- 坐标换算 ---------- */

const toScreen = (x, y) => [x * scale, (BASELINE - y) * scale];
const toGlyph = (x, y) => [x / scale, BASELINE - y / scale];

function medianPath(median) {
  return median.map(([x, y], i) => (i ? 'L' : 'M') + toScreen(x, y).map((v) => v.toFixed(2)).join(' ')).join(' ');
}

/* ---------- 绘制 ---------- */

function drawGrid() {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, W);

  ctx.strokeStyle = '#dfe2ea';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, W - 2, W - 2);

  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = '#e8ebf2';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, W);
  ctx.moveTo(0, W / 2); ctx.lineTo(W, W / 2);
  ctx.moveTo(0, 0); ctx.lineTo(W, W);
  ctx.moveTo(W, 0); ctx.lineTo(0, W);
  ctx.stroke();
  ctx.restore();
}

function fillStroke(d, color) {
  ctx.fillStyle = color;
  ctx.fill(new Path2D(d));
}

function redraw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, W);
  drawGrid();

  const data = state.data;
  if (data) {
    ctx.save();
    ctx.translate(0, BASELINE * scale);
    ctx.scale(scale, -scale);
    data.strokes.forEach((d, i) => {
      if (i < state.done) {
        // 描红模式下，已经写对的笔画用淡墨垫着；默写模式不垫
        if (store.get('mode') === 'trace') fillStroke(d, '#c7cbd6');
      } else if (store.get('mode') === 'trace') {
        // 还没写的笔画淡淡铺一层，就是「描红」的那层底字
        fillStroke(d, i === state.done ? 'rgba(76, 92, 245, 0.13)' : 'rgba(27, 31, 39, 0.1)');
      }
    });
    ctx.restore();

    // 当前笔的中心线：虚线，提示起笔方向与弧度
    if (store.get('guide') === 'on' && state.done < data.medians.length) {
      const m = data.medians[state.done];
      if (m && m.length > 1) {
        ctx.save();
        ctx.setLineDash([7, 7]);
        ctx.strokeStyle = 'rgba(76, 92, 245, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.lineCap = 'round';
        ctx.stroke(new Path2D(medianPath(m)));
        ctx.restore();
      }
    }
  }

  // 用户已经写对的笔画
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#1b1f27';
  ctx.lineWidth = Math.max(4, W * 0.024);
  for (const pts of state.ink) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }

  if (state.drawing && state.drawing.length) {
    ctx.strokeStyle = '#4c5cf5';
    ctx.beginPath();
    state.drawing.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }
}

/* ---------- 判分 ---------- */

function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx;
  const y = a[1] + t * dy;
  return Math.hypot(p[0] - x, p[1] - y);
}

function distToPolyline(p, poly) {
  if (poly.length === 1) return Math.hypot(p[0] - poly[0][0], p[1] - poly[0][1]);
  let best = Infinity;
  for (let i = 1; i < poly.length; i++) {
    const d = distToSegment(p, poly[i - 1], poly[i]);
    if (d < best) best = d;
  }
  return best;
}

/** 沿折线按弧长均匀取 n 个点，用来算覆盖完整度 */
function resample(poly, n) {
  const lens = [0];
  let total = 0;
  for (let i = 1; i < poly.length; i++) {
    total += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    lens.push(total);
  }
  if (total < 1) return [poly[0]];
  const out = [];
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    let i = 1;
    while (i < lens.length - 1 && lens[i] < target) i++;
    const span = lens[i] - lens[i - 1] || 1;
    const t = (target - lens[i - 1]) / span;
    out.push([
      poly[i - 1][0] + (poly[i][0] - poly[i - 1][0]) * t,
      poly[i - 1][1] + (poly[i][1] - poly[i - 1][1]) * t
    ]);
  }
  return out;
}

function scoreStroke(screenPts, median) {
  const pts = screenPts.map(([x, y]) => toGlyph(x, y));
  if (pts.length < 2) return 0;

  let sum = 0;
  for (const p of pts) sum += distToPolyline(p, median);
  const mean = sum / pts.length;

  const samples = resample(median, 36);
  let covered = 0;
  for (const s of samples) {
    let near = Infinity;
    for (const p of pts) {
      const d = Math.hypot(p[0] - s[0], p[1] - s[1]);
      if (d < near) near = d;
      if (near < 110) break;
    }
    if (near < 110) covered++;
  }
  const coverage = covered / samples.length;
  const fit = Math.max(0, Math.min(1, 1 - mean / 190));
  return Math.round((fit * 0.55 + coverage * 0.45) * 100);
}

/* ---------- 交互 ---------- */

function updateHead() {
  const total = state.data ? state.data.strokes.length : 0;
  $('strokeHint').textContent = total
    ? `第 ${Math.min(state.done + 1, total)} 笔 / 共 ${total} 笔`
    : '第 — 笔 / 共 — 笔';
  $('stDone').innerHTML = `${state.done}<small>/${total || '—'}</small>`;
  $('stChars').innerHTML = `${state.chars}<small>字</small>`;
  const avg = state.scores.length
    ? Math.round(state.scores.reduce((a, b) => a + b, 0) / state.scores.length)
    : null;
  $('stScore').textContent = avg == null ? '—' : String(avg);
}

function localPoint(e) {
  const r = canvas.getBoundingClientRect();
  return [
    (e.clientX - r.left) * (W / r.width),
    (e.clientY - r.top) * (W / r.height)
  ];
}

function finishStroke() {
  const pts = state.drawing;
  state.drawing = null;
  if (!pts || pts.length < 4) { redraw(); return; }

  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (len < W * 0.04) { redraw(); return; }

  const median = state.data && state.data.medians[state.done];
  if (!median) { redraw(); return; }

  const score = scoreStroke(pts, median);
  if (score < PASS) {
    $('padHint').textContent = `这一笔 ${score} 分，没到 ${PASS} 分，擦掉重写`;
    toast(`差一点（${score} 分），再来一次`, true);
    redraw();
    return;
  }

  state.scores.push(score);
  state.ink.push(pts);
  state.done++;
  $('padHint').textContent = `第 ${state.done} 笔 ${score} 分`;

  if (state.done >= state.data.strokes.length) {
    state.chars++;
    const avg = Math.round(state.scores.reduce((a, b) => a + b, 0) / state.scores.length);
    $('padHint').textContent = `「${state.ch}」写完了，平均 ${avg} 分。换一个字继续。`;
    toast(`写完「${state.ch}」，平均 ${avg} 分`);
  }
  redraw();
  updateHead();
}

canvas.addEventListener('pointerdown', (e) => {
  if (!state.data || state.done >= state.data.strokes.length) return;
  stopPlay();
  canvas.setPointerCapture(e.pointerId);
  state.drawing = [localPoint(e)];
  redraw();
});

canvas.addEventListener('pointermove', (e) => {
  if (!state.drawing) return;
  const p = localPoint(e);
  const last = state.drawing[state.drawing.length - 1];
  if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.2) return;
  state.drawing.push(p);
  redraw();
});

canvas.addEventListener('pointerup', finishStroke);
canvas.addEventListener('pointercancel', () => { state.drawing = null; redraw(); });

/* ---------- 笔顺播放 ---------- */

function stopPlay() {
  if (!state.timer) return;
  clearInterval(state.timer);
  state.timer = 0;
  $('playBtn').textContent = '播放笔顺';
}

$('playBtn').addEventListener('click', () => {
  if (!state.data) return;
  if (state.timer) { stopPlay(); return; }
  state.ink = [];
  state.scores = [];
  state.done = 0;
  $('playBtn').textContent = '停止';
  state.timer = setInterval(() => {
    if (!state.data || state.done >= state.data.strokes.length) { stopPlay(); return; }
    state.done++;
    redraw();
    updateHead();
  }, 460);
});

$('prevBtn').addEventListener('click', () => {
  stopPlay();
  if (!state.done) return;
  state.done--;
  state.scores.pop();
  state.ink.pop();
  redraw();
  updateHead();
});

$('clearBtn').addEventListener('click', () => {
  stopPlay();
  state.done = 0;
  state.scores = [];
  state.ink = [];
  redraw();
  updateHead();
  $('padHint').textContent = '清空好了，从第一笔重新开始';
});

$('nextBtn').addEventListener('click', () => {
  let ch = state.ch;
  while (ch === state.ch) ch = POOL[Math.floor(Math.random() * POOL.length)];
  $('charInput').value = ch;
  loadChar(ch);
});

/* ---------- 载入字形 ---------- */

async function loadChar(ch) {
  ch = String(ch || '').trim().slice(-1);
  if (!ch) return;
  stopPlay();
  $('strokeHint').textContent = '读取笔顺…';
  $('padHint').textContent = `正在取「${ch}」的笔画数据…`;

  try {
    const res = await fetch(`${DATA_BASE}${encodeURIComponent(ch)}.json`, { cache: 'force-cache' });
    if (!res.ok) throw new Error('not-found');
    const data = await res.json();
    if (!data || !Array.isArray(data.strokes) || !data.strokes.length) throw new Error('not-found');
    state.ch = ch;
    state.data = data;
    state.done = 0;
    state.scores = [];
    state.ink = [];
    state.drawing = null;
    $('padHint').textContent = '按住写第一笔，松手判定';
    redraw();
    updateHead();
  } catch (err) {
    state.data = null;
    $('padHint').textContent = `没找到「${ch}」的笔顺数据。需要联网，简体常用字覆盖最好。`;
    $('strokeHint').textContent = '第 — 笔 / 共 — 笔';
    redraw();
    updateHead();
  }
}

$('charInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loadChar(e.target.value);
});
$('loadBtn').addEventListener('click', () => loadChar($('charInput').value));

bindAll(document, store, {
  onChange(key) {
    if (key === 'mode' || key === 'guide') redraw();
  }
});

redraw();
loadChar($('charInput').value);