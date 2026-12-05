/**
 * 字体侦探
 *
 * 和 lookup.js 用同一套 32×32 墨迹格，但查的方向反过来：
 *   截图查字：不知道是哪个字，拿图去比 6000 个候选字；
 *   这里    ：知道是哪个字（用户自己填），拿图去比 30 款字体的同一个字。
 *
 * 字体这一侧不下载字体文件（一款几 MB 到二十几 MB，比不起），
 * 改读离线预生成的 16×16 指纹（scripts/make_print_index.py），
 * 一个字 30 款字体一共 4 KB 左右，按字按需拉。
 */

import { gridFromSource, GRID_OUT } from '../core/image-grid.js';
import { $, escHtml, toast } from '../core/dom.js';
import { asset } from '../core/paths.js';

const GRID = 16;              // 指纹边长
const CELL_BYTES = GRID * GRID / 2; // 4 bit 量化，128 字节
const MAX_SIDE = 1600;        // 画布内部最长边，防止超大图占内存
const TOP_N = 8;

const state = {
  img: null,
  sel: null,      // 选区，画布坐标 {x,y,w,h}；null 表示整张
  grid: null,     // 32×32 墨迹格
  char: '',
  autoThr: true,  // 阈值是否还在自动挡（用户拖过滑块就转手动）
  token: 0
};

const printsCache = new Map();
let libPromise = null;
let fontsMeta = new Map();   // 字体名 → fonts.json 里那一条（拿体积，好让「看真字」前有个预期）
let fontsMetaPromise = null;
let matchTimer = 0;
let drag = null;

const el = {
  imgInput: $('imgInput'),
  pickBtn: $('pickBtn'),
  pasteBtn: $('pasteBtn'),
  demoBtn: $('demoBtn'),
  clearBtn: $('clearBtn'),
  drop: $('dropZone'),
  emptyHint: $('emptyHint'),
  stageWrap: $('stageWrap'),
  stage: $('stageCv'),
  overlay: $('selCv'),
  invert: $('invert'),
  thr: $('thr'),
  thrVal: $('thrVal'),
  srcCv: $('srcCv'),
  gridCv: $('gridCv'),
  gridHint: $('gridHint'),
  charInput: $('charInput'),
  runBtn: $('runBtn'),
  charHint: $('charHint'),
  matchHint: $('matchHint'),
  verdict: $('verdict'),
  list: $('list')
};

/* ---------- 图片 ---------- */

async function loadImageFile(file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('这不是图片');
  if (typeof createImageBitmap === 'function') return createImageBitmap(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片读不了'));
    img.src = URL.createObjectURL(file);
  });
}

async function setImage(source) {
  try {
    const img = source instanceof Blob ? await loadImageFile(source) : source;
    state.img = img;
    state.sel = null;
    state.autoThr = true;
    const w = img.width || img.naturalWidth;
    const h = img.height || img.naturalHeight;
    if (!w || !h) throw new Error('图片尺寸读不出来');
    const s = Math.min(1, MAX_SIDE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * s));
    const chh = Math.max(1, Math.round(h * s));

    el.stage.width = cw;
    el.stage.height = chh;
    el.overlay.width = cw;
    el.overlay.height = chh;
    const ctx = el.stage.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, cw, chh);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cw, chh);

    el.emptyHint.hidden = true;
    el.stageWrap.hidden = false;
    el.drop.classList.add('has-img');
    el.clearBtn.hidden = false;
    fitStage();
    drawOverlay();
    computeGrid();
  } catch (e) {
    toast(e.message, true);
  }
}

function resetImage() {
  state.img = null;
  state.sel = null;
  state.grid = null;
  state.autoThr = true;
  state.token++;
  el.thrVal.textContent = '自动';
  el.stageWrap.hidden = true;
  el.emptyHint.hidden = false;
  el.drop.classList.remove('has-img');
  el.clearBtn.hidden = true;
  el.stage.width = el.stage.height = 1;
  el.overlay.width = el.overlay.height = 1;
  el.stageWrap.style.width = '';
  clearCanvas(el.srcCv);
  clearCanvas(el.gridCv);
  el.gridHint.textContent = '';
  el.matchHint.textContent = '—';
  el.verdict.hidden = true;
  state.char = '';
  el.charInput.value = '';
  el.charHint.textContent = '收 GB2312 一级 3755 个常用字，生僻字会提示查不到';
  el.list.innerHTML = '<div class="dict-empty">先给一张图，再填上这个字</div>';
}

/* ---------- 选区 ---------- */

/**
 * 按容器宽度和最大高度算显示尺寸，只改外层容器的宽度：
 * 画布本身交给 CSS 撑满，覆盖层就能和画布严丝合缝对齐。
 */
function fitStage() {
  if (!state.img || !el.stage.width) return;
  const avail = el.drop.clientWidth || el.stage.width;
  const k = Math.max(0.2, Math.min(avail / el.stage.width, 380 / el.stage.height, 3));
  el.stageWrap.style.width = `${Math.round(el.stage.width * k)}px`;
}

function pointOf(e) {
  const r = el.overlay.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) * (el.overlay.width / r.width),
    y: (e.clientY - r.top) * (el.overlay.height / r.height)
  };
}

function rectOf(a, b) {
  const x = Math.max(0, Math.min(a.x, b.x));
  const y = Math.max(0, Math.min(a.y, b.y));
  const x2 = Math.min(el.overlay.width, Math.max(a.x, b.x));
  const y2 = Math.min(el.overlay.height, Math.max(a.y, b.y));
  return { x, y, w: x2 - x, h: y2 - y };
}

function drawOverlay() {
  const ctx = el.overlay.getContext('2d');
  ctx.clearRect(0, 0, el.overlay.width, el.overlay.height);
  const s = state.sel;
  if (!s) return;
  ctx.fillStyle = 'rgba(15,18,25,0.45)';
  ctx.fillRect(0, 0, el.overlay.width, el.overlay.height);
  ctx.clearRect(s.x, s.y, s.w, s.h);
  ctx.strokeStyle = '#0f766e';
  ctx.lineWidth = Math.max(2, el.overlay.width / 400);
  ctx.strokeRect(s.x, s.y, s.w, s.h);
}

el.overlay.addEventListener('pointerdown', (e) => {
  if (!state.img) return;
  try { el.overlay.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有真实指针，忽略 */ }
  const p = pointOf(e);
  drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
});

el.overlay.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = pointOf(e);
  drag.x1 = p.x;
  drag.y1 = p.y;
  state.sel = rectOf({ x: drag.x0, y: drag.y0 }, { x: drag.x1, y: drag.y1 });
  drawOverlay();
});

function endDrag(e) {
  if (!drag) return;
  const p = pointOf(e);
  const r = rectOf({ x: drag.x0, y: drag.y0 }, { x: p.x, y: p.y });
  drag = null;
  // 只是点了一下（没拖动）就当没发生，别把已经框好的选区清掉
  if (r.w < 6 || r.h < 6) { drawOverlay(); return; }
  state.sel = r;
  state.autoThr = true;
  drawOverlay();
  computeGrid();
}
el.overlay.addEventListener('pointerup', endDrag);
el.overlay.addEventListener('pointercancel', () => { drag = null; drawOverlay(); });

/* ---------- 取格 ---------- */

function clearCanvas(cv) {
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
}

function computeGrid() {
  if (!state.img) return;
  const s = state.sel || { x: 0, y: 0, w: el.stage.width, h: el.stage.height };
  if (s.w < 2 || s.h < 2) return;
  const ctx = el.stage.getContext('2d', { willReadFrequently: true });
  let data;
  try {
    data = ctx.getImageData(Math.round(s.x), Math.round(s.y), Math.round(s.w), Math.round(s.h));
  } catch (e) {
    toast('这张图取不出来像素，换一张试试', true);
    return;
  }

  // 照片的底色、噪点、渐变各不相同，固定 0.12 经常把背景也算成墨。
  // 先按中位数估一个底色把它减掉（否则深色照片会留下一层灰底，
  // 和字体指纹那边的纯黑底对不上），再用 Otsu 找分界；
  // 用户拖过滑块之后才改用手动值。
  const ink = inkMap(data.data, el.invert.checked);
  const floor = percentile(ink, 0.5);
  const denom = Math.max(0.08, 1 - floor);
  const norm = new Float32Array(ink.length);
  for (let i = 0; i < ink.length; i++) {
    norm[i] = Math.min(1, Math.max(0, (ink[i] - floor) / denom));
  }

  if (state.autoThr) {
    const t = Math.min(0.8, Math.max(0.06, otsu(norm)));
    el.thr.value = t.toFixed(2);
    el.thrVal.textContent = `${t.toFixed(2)} 自动`;
  }

  const thr = Number(el.thr.value);
  const id = ctx.createImageData(data.width, data.height);
  for (let i = 0, p = 0; i < norm.length; i++, p += 4) {
    const v = Math.round(norm[i] * 255);
    id.data[p] = v;
    id.data[p + 1] = v;
    id.data[p + 2] = v;
    id.data[p + 3] = 255;
  }
  // 这张图本身就是墨量图，invert: true 让 image-grid 把亮度当成墨
  state.grid = gridFromSource(id, {
    invert: true,
    threshold: thr
  });
  drawSrcPreview(s);
  drawGridPreview();

  let hint = '';
  if (!state.grid) {
    hint = '这一块里没找到墨迹：调一下阈值，或勾上反色';
  } else {
    let on = 0;
    for (let i = 0; i < norm.length; i++) if (norm[i] > thr) on++;
    const ratio = on / norm.length;
    if (ratio > 0.55) hint = '这一块大半都是墨迹，多半把整个背景都框进来了：框出单个字更准';
    else if (ratio < 0.02) hint = '墨迹太少，可能框到了空白处';
  }
  el.gridHint.textContent = hint;
  scheduleMatch();
}

/** 直方图分位数，用来估底色 */
function percentile(values, q) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < values.length; i++) {
    hist[Math.min(255, Math.max(0, Math.round(values[i] * 255)))]++;
  }
  const target = values.length * q;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i / 255;
  }
  return 0;
}

/** RGBA → 0..1 的墨量图，公式和 image-grid.js 保持一致 */
function inkMap(data, invert) {
  const out = new Float32Array(data.length / 4);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const a = data[i + 3] / 255;
    const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
    out[p] = a * (invert ? lum : 1 - lum);
  }
  return out;
}

/** 大津法：按灰度直方图找前景/背景的分界，返回 0..1 */
function otsu(ink) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < ink.length; i++) {
    const b = Math.min(255, Math.max(0, Math.round(ink[i] * 255)));
    hist[b]++;
  }
  const total = ink.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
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
    if (v > bestVar) { bestVar = v; best = t; }
  }
  return best / 255;
}

function drawSrcPreview(s) {
  const cv = el.srcCv;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  const k = Math.min(cv.width / s.w, cv.height / s.h);
  const dw = s.w * k;
  const dh = s.h * k;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(el.stage, s.x, s.y, s.w, s.h, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
}

function drawGridPreview() {
  const cv = el.gridCv;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!state.grid) return;
  const cell = cv.width / GRID_OUT;
  for (let y = 0; y < GRID_OUT; y++) {
    for (let x = 0; x < GRID_OUT; x++) {
      const v = state.grid[y * GRID_OUT + x];
      ctx.fillStyle = `rgb(${255 - v},${255 - v},${255 - v})`;
      ctx.fillRect(x * cell, y * cell, Math.ceil(cell), Math.ceil(cell));
    }
  }
}

/* ---------- 指纹 ---------- */

function loadLib() {
  if (!libPromise) {
    libPromise = fetch(asset('data/print/index.json'))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('字体清单加载失败'))));
  }
  return libPromise;
}

/* 字体的体积只影响「点开看真字」时的等待时间，取不到也不影响比对，所以失败就当空表 */
function loadFontsMeta() {
  if (!fontsMetaPromise) {
    fontsMetaPromise = fetch(asset('fonts/fonts.json'))
      .then((r) => (r.ok ? r.json() : { fonts: [] }))
      .then((d) => {
        const map = new Map();
        (d.fonts || []).forEach((f) => { if (f && f.name) map.set(f.name, f); });
        return map;
      })
      .catch(() => new Map())
      .then((map) => { fontsMeta = map; return map; });
  }
  return fontsMetaPromise;
}

async function loadPrints(ch) {
  if (printsCache.has(ch)) return printsCache.get(ch);
  const url = asset(`data/print/${ch.codePointAt(0).toString(16).padStart(4, '0')}.bin`);
  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error('no-print');
    err.code = res.status;
    throw err;
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length < 6) throw new Error('指纹文件不完整');
  const grid = buf[4];
  const count = buf[5];
  if (grid !== GRID || buf.length < 6 + count * CELL_BYTES) throw new Error('指纹格式对不上');
  const cells = [];
  for (let i = 0; i < count; i++) {
    cells.push(buf.subarray(6 + i * CELL_BYTES, 6 + (i + 1) * CELL_BYTES));
  }
  const obj = { grid, count, cells };
  printsCache.set(ch, obj);
  return obj;
}

/** 32×32 墨迹格 → 16×16 浮点向量（2×2 平均） */
function toGrid16(grid) {
  const out = new Float32Array(GRID * GRID);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      let s = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          s += grid[(y * 2 + dy) * GRID_OUT + x * 2 + dx];
        }
      }
      out[y * GRID + x] = s / 4;
    }
  }
  return out;
}

function unpackCell(cell) {
  const out = new Float32Array(GRID * GRID);
  for (let i = 0; i < CELL_BYTES; i++) {
    const b = cell[i];
    out[i * 2] = (b >> 4) * 17;
    out[i * 2 + 1] = (b & 15) * 17;
  }
  return out;
}

function hasInk(cell) {
  for (let i = 0; i < cell.length; i++) if (cell[i]) return true;
  return false;
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/* ---------- 比对 ---------- */

function scheduleMatch() {
  clearTimeout(matchTimer);
  matchTimer = setTimeout(runMatch, 120);
}

async function runMatch() {
  const ch = state.char;
  el.verdict.hidden = true;
  if (!state.img) {
    el.list.innerHTML = '<div class="dict-empty">先给一张图，再填上这个字</div>';
    return;
  }
  if (!state.grid) {
    el.list.innerHTML = '<div class="dict-empty">这一块里没取到墨迹，调一下阈值或重框</div>';
    return;
  }
  if (!ch) {
    el.list.innerHTML = '<div class="dict-empty">在右边填上这个是哪个字</div>';
    el.matchHint.textContent = '—';
    return;
  }

  const token = ++state.token;
  el.matchHint.textContent = '比对中…';
  let lib;
  let prints;
  try {
    [lib, prints] = await Promise.all([loadLib(), loadPrints(ch)]);
  } catch (e) {
    if (token !== state.token) return;
    el.matchHint.textContent = '—';
    if (e.code === 404) {
      el.list.innerHTML = `<div class="dict-empty">指纹库里没有「${escHtml(ch)}」<br><span class="hint">只收了 GB2312 一级 3755 个常用字</span></div>`;
    } else {
      el.list.innerHTML = `<div class="dict-empty">${escHtml(e.message || '加载失败')}</div>`;
    }
    return;
  }
  if (token !== state.token) return;

  const q = toGrid16(state.grid);
  const rows = [];
  prints.cells.forEach((cell, i) => {
    if (!hasInk(cell)) return;      // 这款字体没这个字，跳过
    rows.push({ i, score: cosine(q, unpackCell(cell)) });
  });

  if (!rows.length) {
    el.matchHint.textContent = '—';
    el.list.innerHTML = '<div class="dict-empty">30 款字体里都没有这个字</div>';
    return;
  }

  rows.sort((a, b) => b.score - a.score);
  const top = rows.slice(0, TOP_N);
  const missing = prints.cells.length - rows.length;
  el.matchHint.textContent = `${rows.length} 款参与${missing ? ` · ${missing} 款缺字` : ''}`;
  if (!fontsMeta.size) await loadFontsMeta();
  render(top, lib, prints, ch);
}

/** 查看器的深链：?font=<字体名>&char=<字>&view=glyph 会直接落到这款字体的这个字上 */
function viewerUrl(name, ch) {
  return `./viewer.html?font=${encodeURIComponent(name)}&char=${encodeURIComponent(ch)}&view=glyph`;
}

function sizeText(name) {
  const meta = fontsMeta.get(name);
  if (!meta || !meta.size) return '';
  const mb = meta.size / 1048576;
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(meta.size / 1024))} KB`;
}

function render(rows, lib, prints, ch) {
  const fonts = lib.fonts;
  // 满分留给「同一个字形文件」，截图总归有渲染差异，封顶 99 更诚实
  const pct = (s) => Math.max(1, Math.min(99, Math.round(s * 100)));

  el.list.innerHTML = rows.map((r, i) => {
    const f = fonts[r.i] || { name: '未知', catLabel: '' };
    const p = pct(r.score);
    const size = sizeText(f.name);
    const title = `在查看器里看「${ch}」在「${f.name}」里的真字形${size ? `（要下载 ${size}）` : ''}`;
    // 整行就是一条链接：右键复制、Ctrl+点击、键盘回车都能用
    return `<a class="det-row${i === 0 ? ' is-best' : ''}" href="${viewerUrl(f.name, ch)}"
        target="_blank" rel="noopener" title="${escHtml(title)}">
      <canvas class="det-thumb" width="64" height="64"></canvas>
      <span class="det-meta">
        <span class="det-name">${escHtml(f.name)}</span>
        <span class="det-cat">${escHtml(f.catLabel || '')}${size ? ` · ${size}` : ''}</span>
        <span class="meter"><i style="width:${p}%"></i></span>
      </span>
      <span class="det-score">${p}<i>%</i></span>
      <span class="det-go" aria-hidden="true">›</span>
    </a>`;
  }).join('');

  // 指纹缩略：16×16 放大成像素图，比拉整款字体（几 MB）便宜得多
  el.list.querySelectorAll('.det-thumb').forEach((cv, idx) => {
    const r = rows[idx];
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    const cell = cv.width / GRID;
    const vals = unpackCell(prints.cells[r.i]);
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const v = 255 - vals[y * GRID + x];
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(x * cell, y * cell, Math.ceil(cell), Math.ceil(cell));
      }
    }
  });

  drawVerdict(rows, fonts, ch);
}

function drawVerdict(rows, fonts, ch) {
  const top = rows[0];
  const f = fonts[top.i] || {};
  const s = top.score;
  const gap = rows.length > 1 ? s - rows[1].score : 1;

  let level = 'is-warn';
  let head = '只能算同风格';
  if (s >= 0.84) { level = 'is-ok'; head = '字形高度一致'; }
  else if (s >= 0.72) { level = 'is-ok'; head = '很接近'; }
  else if (s >= 0.6) { level = 'is-warn'; head = '风格相近'; }

  const cats = {};
  rows.slice(0, 5).forEach((r) => {
    const lab = fonts[r.i]?.catLabel || '其他';
    cats[lab] = (cats[lab] || 0) + 1;
  });
  const catText = Object.entries(cats)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v} 款`)
    .join('、');

  let tail = `前五里 ${catText}。`;
  if (rows.length > 1 && gap < 0.015) {
    tail += `第二名的相似度只差 ${Math.round(gap * 100)} 个百分点，两者几乎分不开。`;
  }

  el.verdict.className = `det-verdict ${level}`;
  el.verdict.hidden = false;
  el.verdict.innerHTML = `
    <b>最像：${escHtml(f.name || '未知')}</b>
    <span>${escHtml(f.catLabel || '')} · 相似度 ${Math.min(99, Math.round(s * 100))}% · ${head}</span>
    <em>${escHtml(tail)}</em>
    <a class="det-go-link" href="${viewerUrl(f.name || '', ch)}" target="_blank" rel="noopener">在查看器里看真字形 ›</a>`;
  el.verdict.dataset.char = ch;
}

/* 结果行本身就是 <a>，交给浏览器开新标签，脚本不再插一手 */

/* ---------- 字 ---------- */

function setChar(raw) {
  const ch = [...String(raw || '').trim()][0] || '';
  if (!ch) {
    state.char = '';
    el.charHint.textContent = '收 GB2312 一级 3755 个常用字，生僻字会提示查不到';
    return;
  }
  if (!/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) {
    state.char = '';
    el.charHint.textContent = '只收汉字；字母和符号不在指纹库里';
    return;
  }
  state.char = ch;
  el.charHint.textContent = `当前查：${ch}`;
}

el.charInput.addEventListener('input', () => {
  const v = el.charInput.value;
  const one = [...v.trim()][0] || '';
  if (v !== one) el.charInput.value = one;
  setChar(one);
  scheduleMatch();
});

el.charInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); runMatch(); }
});

el.runBtn.addEventListener('click', () => {
  setChar(el.charInput.value);
  runMatch();
});

/* ---------- 事件 ---------- */

el.pickBtn.addEventListener('click', () => el.imgInput.click());
el.imgInput.addEventListener('change', () => {
  const f = el.imgInput.files && el.imgInput.files[0];
  el.imgInput.value = '';
  if (f) setImage(f);
});

el.pasteBtn.addEventListener('click', async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) { setImage(new File([await item.getType(type)], 'paste.png', { type })); return; }
    }
    toast('剪贴板里没有图片，直接按 Ctrl+V 也行', true);
  } catch (e) {
    toast('读剪贴板被拒了，直接按 Ctrl+V 试试', true);
  }
});

el.demoBtn.addEventListener('click', async () => {
  try {
    const res = await fetch(asset('data/print/demo.png'));
    if (!res.ok) throw new Error('示例图没取到');
    const blob = await res.blob();
    await setImage(blob);
    el.charInput.value = '天';
    setChar('天');
    runMatch();
  } catch (e) {
    toast(e.message, true);
  }
});

el.drop.addEventListener('click', (e) => {
  if (e.target.closest('canvas')) return;
  el.pickBtn.click();
});
el.drop.addEventListener('dragover', (e) => { e.preventDefault(); el.drop.classList.add('is-over'); });
el.drop.addEventListener('dragleave', () => el.drop.classList.remove('is-over'));
el.drop.addEventListener('drop', (e) => {
  e.preventDefault();
  el.drop.classList.remove('is-over');
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) setImage(file);
});

document.addEventListener('paste', (e) => {
  const items = (e.clipboardData && e.clipboardData.items) || [];
  for (const it of items) {
    if (it.type.startsWith('image/')) {
      const f = it.getAsFile();
      if (f) { setImage(f); e.preventDefault(); }
      return;
    }
  }
});

el.clearBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  resetImage();
});

let thrTimer = 0;
el.thr.addEventListener('input', () => {
  state.autoThr = false;
  el.thrVal.textContent = Number(el.thr.value).toFixed(2);
  clearTimeout(thrTimer);
  thrTimer = setTimeout(computeGrid, 160);
});
el.invert.addEventListener('change', () => {
  state.autoThr = true;
  computeGrid();
});

window.addEventListener('resize', fitStage);
