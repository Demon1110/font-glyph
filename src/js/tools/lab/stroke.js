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
  chars: 0
};

/* ---------- 坐标换算 ---------- */

const toScreen = (x, y) => [x * scale, (BASELINE - y) * scale];
const toGlyph = (x, y) => [x / scale, BASELINE - y / scale];

function medianPath(median) {
  return median.map(([x, y], i) => (i ? 'L' : 'M') + toScreen(x, y).map((v) => v.toFixed(2)).join(' ')).join(' ');
}

/** 取中心线的前 p（0~1）段，演示时用来控制笔画露出的长度 */
function partialMedian(median, p) {
  if (p >= 1) return median;
  let total = 0;
  for (let i = 1; i < median.length; i++) {
    total += Math.hypot(median[i][0] - median[i - 1][0], median[i][1] - median[i - 1][1]);
  }
  const target = total * p;
  const out = [median[0]];
  let acc = 0;
  for (let i = 1; i < median.length; i++) {
    const seg = Math.hypot(median[i][0] - median[i - 1][0], median[i][1] - median[i - 1][1]);
    if (acc + seg >= target) {
      const t = seg ? (target - acc) / seg : 0;
      out.push([
        median[i - 1][0] + (median[i][0] - median[i - 1][0]) * t,
        median[i - 1][1] + (median[i][1] - median[i - 1][1]) * t
      ]);
      return out;
    }
    acc += seg;
    out.push(median[i]);
  }
  return out;
}

/** 把折线加粗成一条带子（闭合多边形），当遮罩用：宽度留足，转弯处才不漏 */
function bandPath(poly, half = 110) {
  if (poly.length < 2) return null;
  const left = [];
  const right = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[Math.max(0, i - 1)];
    const b = poly[Math.min(poly.length - 1, i + 1)];
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    left.push([poly[i][0] - dy * half, poly[i][1] + dx * half]);
    right.push([poly[i][0] + dy * half, poly[i][1] - dx * half]);
  }
  const path = new Path2D();
  const pts = left.concat(right.reverse());
  pts.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
  path.closePath();
  return path;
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
    if (play.on) drawPlayback(data);
    else drawUnderlay(data);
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

/** 练字时的底字：已写的垫淡墨，没写的铺一层，当前笔稍微亮一点 */
function drawUnderlay(data) {
  ctx.save();
  ctx.translate(0, BASELINE * scale);
  ctx.scale(scale, -scale);
  data.strokes.forEach((d, i) => {
    if (i < state.done) {
      // 描红模式下，已经写对的笔画用淡墨垫着；默写模式不垫
      if (store.get('mode') === 'trace') fillStroke(d, '#c7cbd6');
    } else if (store.get('mode') === 'trace') {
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

/** 演示时的画面：走过的笔画是实墨，正在写的那一笔沿中心线一点点长出来 */
function drawPlayback(data) {
  const cur = play.idx;
  ctx.save();
  ctx.translate(0, BASELINE * scale);
  ctx.scale(scale, -scale);
  data.strokes.forEach((d, i) => {
    const path = new Path2D(d);
    if (i < cur) {
      ctx.fillStyle = '#1b1f27';
      ctx.fill(path);
      return;
    }
    // 还没轮到 / 正在写的笔画先铺一层浅影，让整个字的轮廓一直在
    ctx.fillStyle = i === cur ? 'rgba(27, 31, 39, 0.05)' : 'rgba(27, 31, 39, 0.09)';
    ctx.fill(path);
    if (i === cur && play.phase === 'draw' && play.progress > 0) {
      const m = data.medians[i];
      if (m && m.length > 1) {
        ctx.save();
        // 用沿中心线的一条粗带子当遮罩，笔画就顺着笔锋露出来
        ctx.clip(bandPath(partialMedian(m, play.progress)));
        ctx.fillStyle = '#1b1f27';
        ctx.fill(path);
        ctx.restore();
      }
    }
  });
  ctx.restore();

  // 起笔点：演示到哪一笔，就在那一笔的开头点个圈，免得看漏第一笔
  const median = data.medians[cur];
  if (median && median.length) {
    const [x, y] = toScreen(median[0][0], median[0][1]);
    const fresh = play.phase === 'lead' || play.progress < 0.2;
    ctx.save();
    ctx.globalAlpha = fresh ? 1 : 0.25;
    ctx.beginPath();
    ctx.arc(x, y, fresh ? 10 : 7, 0, Math.PI * 2);
    ctx.fillStyle = '#4c5cf5';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, fresh ? 10 : 7, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(76, 92, 245, 0.35)';
    ctx.lineWidth = fresh ? 8 : 4;
    ctx.stroke();
    ctx.restore();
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
  const cur = play.on ? play.idx : state.done;
  $('strokeHint').textContent = total
    ? `第 ${Math.min(cur + 1, total)} 笔 / 共 ${total} 笔`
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
  if (!state.data) return;
  if (play.on) { $('padHint').textContent = '正在演示笔顺，点「停止」就能接着写'; return; }
  if (state.done >= state.data.strokes.length) {
    $('padHint').textContent = `「${state.ch}」已经写完了，点清空重写或换一个字`;
    return;
  }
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

/* ---------- 笔顺演示 ---------- */

const LEAD = 280;    // 每一笔起手前的停顿，让人看见起笔那个圆圈
const GAP = 150;     // 两笔之间的间隔
const HOLD = 640;    // 整字演示完停留多久再清场

const play = {
  on: false,
  raf: 0,
  hold: 0,
  idx: 0,
  phase: 'lead',     // lead 起手停顿 / draw 正在长出来 / gap 两笔之间 / done 收尾
  t: 0,
  dur: 320,
  progress: 0,
  last: 0
};

function strokeDuration(median) {
  let len = 0;
  for (let i = 1; i < (median ? median.length : 0); i++) {
    len += Math.hypot(median[i][0] - median[i - 1][0], median[i][1] - median[i - 1][1]);
  }
  return Math.max(300, Math.min(720, len * 1.05 + 110));
}

/** 停掉演示；reset 为真时把练习进度一起归零，回到「从第一笔开始写」 */
function stopPlay(reset = true) {
  if (play.raf) { cancelAnimationFrame(play.raf); play.raf = 0; }
  if (play.hold) { clearTimeout(play.hold); play.hold = 0; }
  const was = play.on;
  play.on = false;
  play.phase = 'lead';
  play.idx = 0;
  play.progress = 0;
  play.t = 0;
  $('playBtn').textContent = '播放笔顺';
  if (reset && was) {
    state.done = 0;
    state.scores = [];
    state.ink = [];
    state.drawing = null;
    redraw();
    updateHead();
  }
  return was;
}

function startPlay() {
  if (!state.data) return;
  stopPlay(false);
  state.done = 0;
  state.scores = [];
  state.ink = [];
  state.drawing = null;
  play.on = true;
  play.idx = 0;
  play.phase = 'lead';
  play.progress = 0;
  play.t = 0;
  play.last = 0;
  play.dur = strokeDuration(state.data.medians[0]);
  $('playBtn').textContent = '停止';
  $('padHint').textContent = '从蓝圈那一处起笔，跟着笔画看一遍';
  redraw();
  updateHead();
  play.raf = requestAnimationFrame(tickPlay);
}

function tickPlay(now) {
  if (!play.on) return;
  const dt = play.last ? Math.min(64, now - play.last) : 16;
  play.last = now;
  play.t += dt;

  if (play.phase === 'lead') {
    if (play.t >= LEAD) { play.phase = 'draw'; play.t = 0; }
  } else if (play.phase === 'draw') {
    play.progress = Math.min(1, play.t / play.dur);
    if (play.progress >= 1) {
      const next = play.idx + 1;
      if (next >= state.data.strokes.length) { redraw(); finishPlay(); return; }
      play.idx = next;
      play.phase = 'gap';
      play.t = 0;
      play.progress = 0;
      play.dur = strokeDuration(state.data.medians[next]);
      updateHead();
    }
  } else if (play.phase === 'gap' && play.t >= GAP) {
    play.phase = 'lead';
    play.t = 0;
  }

  redraw();
  play.raf = requestAnimationFrame(tickPlay);
}

function finishPlay() {
  if (play.raf) { cancelAnimationFrame(play.raf); play.raf = 0; }
  play.phase = 'done';
  const n = state.data.strokes.length;
  $('padHint').textContent = `「${state.ch}」共 ${n} 笔，演示完了`;
  play.hold = setTimeout(() => {
    play.hold = 0;
    stopPlay();
    $('padHint').textContent = '从第一笔开始，按住写';
  }, HOLD);
}

$('playBtn').addEventListener('click', () => {
  if (!state.data) return;
  if (play.on) {
    stopPlay();
    $('padHint').textContent = '停下来吧，从第一笔开始写';
    return;
  }
  startPlay();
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