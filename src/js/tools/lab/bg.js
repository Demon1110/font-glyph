/**
 * 图片去背景（颜色距离版）
 *
 * 不是模型，是老老实实算颜色距离：
 *   1. 从四条边采样，把出现最多的几个颜色当背景
 *   2. 每个像素算到最近背景色的距离
 *   3. 距离 ≤ 容差 → 全透明；距离落在 [容差, 容差+柔化] → 按比例给半透明
 *
 * 这个做法对纯色、渐变、扫描件的白底非常有效，对复杂背景无能为力——
 * 页面上写清楚了，不假装是 AI 抠图。
 *
 * 预览与导出共用同一份 ImageData（原图最长边限到 2000），
 * 改滑杆只是重跑一遍循环，不重新解码图片。
 */

import { $ } from '../../core/dom.js';
import { createStore, localPersist } from '../../core/signal.js';
import { bindAll } from '../../core/bind.js';
import { decodeImage, fitBox, makeCanvas, checker, saveCanvas, toast, imageError } from './kit.js';

const MAX_WORK = 2000;
const store = createStore(
  { tolerance: 28, softness: 12, autoBg: true, bgColor: '#ffffff' },
  { persist: localPersist('lab:bg:v1'), version: 1 }
);

const out = $('out');
const ctx = out.getContext('2d');
const stage = $('stage');

const S = {
  file: null,
  img: null,
  base: null,      // 原图（限到 MAX_WORK），对比模式用
  work: null,      // 结果画布，导出直接取它
  src: null,       // 原图 ImageData
  dst: null,       // 结果 ImageData
  colors: [],      // 背景色候选 [[r,g,b], ...]
  pw: 640, ph: 420,
  ratio: 0.72,     // 预览区高宽比，跟着当前图片走
  fit: null,       // 图片在预览区里的实际落点
  cmp: 0,
  picking: false
};

/* ---------- 背景色采样 ---------- */

function borderColors(src) {
  const { width: w, height: h, data } = src;
  const buckets = new Map();
  const push = (x, y) => {
    const i = (y * w + x) * 4;
    if (data[i + 3] < 16) return;
    // 每通道取高 4 位当桶名：相邻的颜色会被归到一起
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { n: 0, r: 0, g: 0, b: 0 }));
    b.n++; b.r += data[i]; b.g += data[i + 1]; b.b += data[i + 2];
  };

  const step = Math.max(1, Math.floor(Math.min(w, h) / 160));
  const band = Math.max(1, Math.round(Math.min(w, h) * 0.01)); // 只取最外圈 1%
  for (let t = 0; t < band; t++) {
    for (let x = 0; x < w; x += step) {
      push(x, t);
      push(x, h - 1 - t);
    }
  }
  for (let t = 0; t < band; t++) {
    for (let y = 0; y < h; y += step) {
      push(t, y);
      push(w - 1 - t, y);
    }
  }

  const top = [...buckets.values()].sort((a, b) => b.n - a.n).slice(0, 4);
  const colors = [];
  for (const b of top) {
    const c = [Math.round(b.r / b.n), Math.round(b.g / b.n), Math.round(b.b / b.n)];
    // 跟已有候选太近就不重复计，免得容差被同一个颜色吃满
    if (colors.some((o) => Math.hypot(o[0] - c[0], o[1] - c[1], o[2] - c[2]) < 24)) continue;
    colors.push(c);
  }
  return colors.length ? colors : [[255, 255, 255]];
}

/* ---------- 核心计算 ---------- */

function process() {
  const src = S.src;
  if (!src) return;
  const t0 = performance.now();

  const { tolerance: tol, softness: soft } = store.get();
  const colors = store.get('autoBg') ? S.colors : [hexToRgb(store.get('bgColor'))];

  const d = src.data;
  const dst = S.dst || new ImageData(src.width, src.height);
  const o = dst.data;
  const falloff = Math.max(1e-6, soft);

  for (let i = 0; i < d.length; i += 4) {
    let best = Infinity;
    for (let k = 0; k < colors.length; k++) {
      const c = colors[k];
      const dr = d[i] - c[0];
      const dg = d[i + 1] - c[1];
      const db = d[i + 2] - c[2];
      const q = dr * dr + dg * dg + db * db;
      if (q < best) best = q;
    }
    const dist = Math.sqrt(best);
    o[i] = d[i];
    o[i + 1] = d[i + 1];
    o[i + 2] = d[i + 2];

    let a = d[i + 3];
    if (dist <= tol) a = 0;
    else if (dist < tol + falloff) a = Math.round(a * (dist - tol) / falloff);
    o[i + 3] = a;
  }

  // 结果写回工作画布，预览和导出都从这里取
  const wc = S.work.getContext('2d');
  wc.putImageData(dst, 0, 0);

  $('stMs').textContent = `${Math.round(performance.now() - t0)} ms`;
  $('stSize').textContent = `${src.width}×${src.height}`;
  $('bgNote').textContent = store.get('autoBg')
    ? `背景色取自图片边缘：${S.colors.slice(0, 3).map(rgbHex).join('、')}`
    : `手动背景色：${store.get('bgColor')}`;

  render();
}

/* ---------- 预览 ---------- */

/** 把图按 contain 放进预览区，返回实际落点；图片比例和画布不一致时才留白，不拉伸 */
function fitRect(iw, ih, bw, bh) {
  const k = Math.min(bw / iw, bh / ih);
  const w = iw * k;
  const h = ih * k;
  return { x: (bw - w) / 2, y: (bh - h) / 2, w, h };
}

function render() {
  const { pw, ph } = S;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, out.width, out.height);

  if (!S.work) { S.fit = null; return; }

  const r = fitRect(S.work.width, S.work.height, pw, ph);
  S.fit = r;

  // 透明的地方铺棋盘格，否则用户以为抠失败了；只铺在图片范围内
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  checker(ctx, pw, ph, 12);
  ctx.restore();

  ctx.drawImage(S.work, r.x, r.y, r.w, r.h);

  if (S.cmp > 0) {
    const w = r.w * (S.cmp / 100);
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, w, r.h);
    ctx.clip();
    // 原图铺白底再画，避免原图自带透明时跟棋盘格混在一起
    ctx.fillStyle = '#fff';
    ctx.fillRect(r.x, r.y, w, r.h);
    ctx.drawImage(S.base, r.x, r.y, r.w, r.h);
    ctx.restore();

    ctx.strokeStyle = 'rgba(27,31,39,.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(r.x + w, r.y);
    ctx.lineTo(r.x + w, r.y + r.h);
    ctx.stroke();
  }
}

/** 舞台尺寸跟着容器走；高度按当前图片的宽高比算，方图不会被压扁 */
function layout() {
  const box = stage.getBoundingClientRect();
  // 减掉舞台自己的左右内边距，否则画布会比内容区宽，被 overflow 裁掉一条
  let pw = Math.max(240, Math.round(box.width - 30));
  let ph = Math.round(pw * S.ratio);
  const CAP = 620;
  // 竖图 / 方图撞到高度上限时收窄宽度，让画布正好裹住图片，不留下两条空白
  if (ph > CAP) {
    ph = CAP;
    pw = Math.max(240, Math.round(CAP / S.ratio));
  }
  S.pw = pw;
  S.ph = ph;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  out.width = pw * dpr;
  out.height = ph * dpr;
  out.style.width = pw + 'px';
  out.style.height = ph + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  render();
}

/* ---------- 载入 ---------- */

async function load(file) {
  const err = imageError(file);
  if (err) { toast(err, true); return; }
  $('bgHint').textContent = '读取中…';
  try {
    const img = await decodeImage(file);
    const { w, h } = fitBox(img.width, img.height, MAX_WORK);
    const work = makeCanvas(w, h);
    const wc = work.getContext('2d', { willReadFrequently: true });
    wc.drawImage(img, 0, 0, w, h);

    S.file = file;
    S.img = img;
    S.work = work;
    S.base = makeCanvas(w, h);
    S.base.getContext('2d').drawImage(img, 0, 0, w, h);
    S.src = wc.getImageData(0, 0, w, h);
    S.dst = null;
    S.colors = borderColors(S.src);

    $('drop').hidden = true;
    $('saveBtn').disabled = false;
    $('pickBtn').disabled = false;
    $('resetBtn').disabled = false;
    $('cmp').disabled = false;
    $('bgHint').textContent = `${file.name} · 原图 ${img.width}×${img.height}`;

    // 预览区按图片比例重排，方图就方、长图就长
    S.ratio = Math.min(2, Math.max(0.3, h / w));
    layout();
    process();
  } catch (e) {
    $('bgHint').textContent = e.message || '读取失败';
    toast(e.message || '读取失败', true);
  }
}

/* ---------- 交互 ---------- */

const input = $('fileInput');
const drop = $('drop');
drop.addEventListener('click', () => input.click());
input.addEventListener('change', () => {
  if (input.files && input.files[0]) load(input.files[0]);
  input.value = '';
});
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('is-over');
  if (e.dataTransfer && e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
});

document.addEventListener('paste', (e) => {
  const items = e.clipboardData ? e.clipboardData.items : [];
  for (const it of items) {
    if (it.type && it.type.startsWith('image/')) { load(it.getAsFile()); break; }
  }
});

$('cmp').addEventListener('input', (e) => {
  S.cmp = Number(e.target.value);
  $('cmpVal').textContent = String(S.cmp);
  render();
});

$('saveBtn').addEventListener('click', async () => {
  if (!S.work) return;
  const base = (S.file ? S.file.name : 'image').replace(/\.[^.]+$/, '');
  try {
    await saveCanvas(S.work, base + '-transparent', 'image/png');
    toast('已导出透明 PNG');
  } catch (e) {
    toast(e.message || '导出失败', true);
  }
});

$('pickBtn').addEventListener('click', () => {
  if (!S.work) return;
  S.picking = !S.picking;
  $('pickBtn').textContent = S.picking ? '取消取色' : '吸管取背景色';
  out.style.cursor = S.picking ? 'crosshair' : '';
  if (S.picking) toast('在图上点一下想当背景的位置');
});

out.addEventListener('click', (e) => {
  if (!S.picking || !S.src || !S.fit) return;
  const r = out.getBoundingClientRect();
  // 画布 CSS 尺寸和预览区一致（pw × ph），先换算到预览区坐标，再落进图片的实际落点
  const px = (e.clientX - r.left) * (S.pw / r.width);
  const py = (e.clientY - r.top) * (S.ph / r.height);
  const f = S.fit;
  const x = Math.floor((px - f.x) * (S.src.width / f.w));
  const y = Math.floor((py - f.y) * (S.src.height / f.h));
  if (x < 0 || y < 0 || x >= S.src.width || y >= S.src.height) return;
  const i = (y * S.src.width + x) * 4;
  const hex = rgbHex([S.src.data[i], S.src.data[i + 1], S.src.data[i + 2]]);
  store.batch(() => {
    store.set('autoBg', false);
    store.set('bgColor', hex);
  });
  S.picking = false;
  $('pickBtn').textContent = '吸管取背景色';
  out.style.cursor = '';
  process();
});

$('resetBtn').addEventListener('click', () => {
  S.work = null;
  S.src = null;
  S.dst = null;
  $('drop').hidden = false;
  $('saveBtn').disabled = true;
  $('pickBtn').disabled = true;
  $('resetBtn').disabled = true;
  $('cmp').disabled = true;
  $('cmp').value = 0;
  S.cmp = 0;
  $('cmpVal').textContent = '0';
  $('bgHint').textContent = '还没有图片';
  $('stSize').textContent = '—';
  $('stMs').textContent = '—';
  S.ratio = 0.72;
  layout();
  render();
});

/* ---------- 工具函数 ---------- */

function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255];
}

function rgbHex([r, g, b]) {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

/* ---------- 接线 ---------- */

let raf = 0;
bindAll(document, store, {
  onChange(key) {
    if (key === 'autoBg' || key === 'bgColor') S.picking = false;
    if (!S.src) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(process);
  }
});

window.addEventListener('resize', () => {
  clearTimeout(layout.timer);
  layout.timer = setTimeout(layout, 160);
});

layout();
render();