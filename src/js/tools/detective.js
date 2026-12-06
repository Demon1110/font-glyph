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

import { gridFromSource, GRID_OUT } from '../font/grid.js';
import { matchGlyphGrid } from '../font/glyph-ocr.js';
import { $, escHtml, toast } from '../core/dom.js';
import { asset } from '../core/paths.js';
import { createStore, localPersist } from '../core/signal.js';
import { bindAll } from '../core/bind.js';
import { createCropStage, cropCanvas } from './crop-box.js';
import { FAMILIES, getCharIndex } from './char-index.js';

const GRID = 16;              // 指纹边长
const CELL_BYTES = GRID * GRID / 2; // 4 bit 量化，128 字节
const TOP_N = 8;

const state = {
  img: null,
  grid: null,     // 32×32 墨迹格
  char: '',
  token: 0
};

/**
 * 三个配置项：分格数、反色、墨迹阈值。阈值有个「自动挡」——自动估出来的值会写回滑块，
 * 所以存的是「当前生效值」，另外用一个 autoThr 记它现在是不是自动算的。
 */
const cfg = createStore({ divide: 3, invert: false, thr: 0.12 },
  { persist: localPersist('detective:settings'), version: 1 });
let autoThr = true;    // 用户拖过滑块就转手动
let writingThr = false; // 自动估值写回 store 时，别再触发一轮重算
let thrReady = false;   // 还没算过阈值时读数只写「自动」，别先蹦出一个 0.12

const printsCache = new Map();
let libPromise = null;
let fontsMeta = new Map();   // 字体名 → fonts.json 里那一条（拿体积，好让「看真字」前有个预期）
let fontsMetaPromise = null;
let matchTimer = 0;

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
  divideSec: $('divideSec'),
  resetBox: $('resetBox'),
  zoomIn: $('zoomIn'),
  zoomOut: $('zoomOut'),
  zoomFit: $('zoomFit'),
  srcCv: $('srcCv'),
  gridCv: $('gridCv'),
  gridHint: $('gridHint'),
  charInput: $('charInput'),
  runBtn: $('runBtn'),
  autoChar: $('autoChar'),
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
    autoThr = true;
    const w = img.width || img.naturalWidth;
    const h = img.height || img.naturalHeight;
    if (!w || !h) throw new Error('图片尺寸读不出来');

    el.emptyHint.hidden = true;
    el.stageWrap.hidden = false;
    el.drop.classList.add('has-img');
    el.clearBtn.hidden = false;
    el.divideSec.hidden = false;
    el.resetBox.hidden = false;

    stage.load(img);
    computeGrid();
  } catch (e) {
    toast(e.message, true);
  }
}

function resetImage() {
  state.img = null;
  state.grid = null;
  autoThr = true;
  state.token++;
  binding.sync();
  el.stageWrap.hidden = true;
  el.emptyHint.hidden = false;
  el.drop.classList.remove('has-img');
  el.clearBtn.hidden = true;
  el.divideSec.hidden = true;
  el.resetBox.hidden = true;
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

/* ---------- 取字舞台 ---------- */

/**
 * 框固定在中间不动，动的是图片：滚轮缩放、按住拖动平移。
 * 取格时按框的坐标回原图裁一块，画面怎么缩都不影响识别用的像素。
 */
const stage = createCropStage({
  canvas: el.stage,
  overlay: el.overlay,
  divide: cfg.get('divide'),
  color: '#0f766e',
  onChange: () => {
    autoThr = true;   // 换了取景位置，原来的阈值不作数，重新自动估
    computeGrid();
  }
});

/* ---------- 取格 ---------- */

function clearCanvas(cv) {
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
}

function computeGrid() {
  if (!state.img) return;
  const rect = stage.imageRect;
  if (!rect || rect.w < 2 || rect.h < 2) return;

  // 从原图裁框里那块，不是从画面上已经缩过的图再截一遍
  let data;
  let crop;
  try {
    crop = cropCanvas(state.img, rect);
    data = crop.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, crop.width, crop.height);
  } catch (e) {
    toast('这张图取不出来像素，换一张试试', true);
    return;
  }

  // 照片的底色、噪点、渐变各不相同，固定 0.12 经常把背景也算成墨。
  // 先按中位数估一个底色把它减掉（否则深色照片会留下一层灰底，
  // 和字体指纹那边的纯黑底对不上），再用 Otsu 找分界；
  // 用户拖过滑块之后才改用手动值。
  const ink = inkMap(data.data, cfg.get('invert'));
  const floor = percentile(ink, 0.5);
  const denom = Math.max(0.08, 1 - floor);
  const norm = new Float32Array(ink.length);
  for (let i = 0; i < ink.length; i++) {
    norm[i] = Math.min(1, Math.max(0, (ink[i] - floor) / denom));
  }

  if (autoThr) {
    const t = Math.min(0.8, Math.max(0.06, otsu(norm)));
    writingThr = true;
    cfg.set('thr', Number(t.toFixed(2)));
    writingThr = false;
    thrReady = true;
    binding.sync();
  }

  const thr = cfg.get('thr');
  const id = new ImageData(data.width, data.height);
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
  drawSrcPreview(crop);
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

function drawSrcPreview(crop) {
  const cv = el.srcCv;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  if (!crop) return;
  const k = Math.min(cv.width / crop.width, cv.height / crop.height);
  const dw = crop.width * k;
  const dh = crop.height * k;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(crop, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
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

el.autoChar.addEventListener('click', guessChar);

/* ---------- 帮我认字 ---------- */

/**
 * 比对得先知道框里是哪个字，可人往往是「看着眼熟但打不出来」。
 * 这里借截图查字那套候选池先认字，认完直接填进输入框并跑比对。
 * 两档参考字族（宋体、黑体）各认一次，取分数高的；细宋体截图拿雅黑认，
 * 会稳定地认成近形字，所以不能只用一档。
 */
const GUESS_FAMILIES = [FAMILIES[1], FAMILIES[0]];  // 宋体、黑体
const HANZI = /[\u3400-\u9fff\uf900-\ufaff]/;

async function guessChar() {
  if (!state.img) { toast('先给一张图', true); return; }
  if (!state.grid) {
    el.charHint.textContent = '这一块里没取到墨迹，调一下阈值或重框';
    return;
  }
  el.autoChar.disabled = true;
  el.runBtn.disabled = true;
  try {
    const rounds = [];
    for (const f of GUESS_FAMILIES) {
      el.charHint.textContent = `正在认字（${f.label}参考）…第一次要现建候选池，约两三秒`;
      let idx;
      try {
        idx = await getCharIndex(f.family, {
          onProgress: (done, total) => {
            el.charHint.textContent = `正在认字（${f.label}参考）：${done.toLocaleString()} / ${total.toLocaleString()}`;
          }
        });
      } catch (e) {
        continue;   // 这档建不起来就换下一档
      }
      const top = (matchGlyphGrid(state.grid, idx, { top: 5 }) || [])
        .filter((h) => HANZI.test(h.char));
      if (top.length) rounds.push({ ...f, top });
    }

    if (!rounds.length) {
      el.charHint.textContent = '认字没跑通，还是手填吧';
      return;
    }
    rounds.sort((a, b) => b.top[0].score - a.top[0].score);
    const best = rounds[0];

    // 指纹库只收 GB2312 一级，认出来的字库里没有就往后顺延
    let chosen = '';
    let chosenScore = 0;
    for (const hit of best.top) {
      try {
        await loadPrints(hit.char);
        chosen = hit.char;
        chosenScore = hit.score;
        break;
      } catch (e) { /* 换个候选 */ }
    }

    const ranked = best.top.map((h) => `「${h.char}」${(h.score * 100).toFixed(0)}%`).join(' · ');
    if (!chosen) {
      el.charHint.textContent = `认出的字指纹库里都没有：${ranked}，手填一个试试`;
      return;
    }

    el.charInput.value = chosen;
    setChar(chosen);
    const alt = rounds.length > 1 ? `（另一档${rounds[1].label}认成「${rounds[1].top[0].char}」）` : '';
    // 认字分低基本只有两个原因：框里混进了邻字，或者这张图不是常用印刷体
    const weak = chosenScore < 0.5 ? ' · 分数偏低：先看框里有没有混进邻字，细宋、手写这类非常用字形也容易偏' : ' · 不对就直接改';
    el.charHint.textContent = `认成「${chosen}」${(chosenScore * 100).toFixed(0)}%（${best.label}参考）${alt}${weak}`;
    await runMatch();
  } finally {
    el.autoChar.disabled = false;
    el.runBtn.disabled = false;
  }
}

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

/** 读数带不带「自动」两个字，取决于当前是不是自动挡 */
const binding = bindAll(document.body, cfg, {
  format: {
    // 还没算过阈值就只写「自动」，别一进页面先蹦一个 0.12
    thr: (v) => (!thrReady ? '自动'
      : (autoThr ? `${Number(v).toFixed(2)} 自动` : Number(v).toFixed(2)))
  }
});

cfg.subscribe((keys) => {
  if (keys.includes('divide')) {
    stage.setDivide(cfg.get('divide'));
    return;
  }
  if (keys.includes('thr')) {
    if (writingThr) return;      // 自动估出来的值，别再反过来触发一轮重算
    autoThr = false;             // 人自己拖的，就用手动值
    thrReady = true;
    binding.sync();
    clearTimeout(thrTimer);
    thrTimer = setTimeout(computeGrid, 160);
    return;
  }
  if (keys.includes('invert')) {
    autoThr = true;              // 反色一变，原来的阈值不作数，重新自动估
    binding.sync();
    computeGrid();
  }
});

const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
el.resetBox.addEventListener('click', stop(() => stage.reset()));
el.zoomIn.addEventListener('click', stop(() => stage.zoom(1.35)));
el.zoomOut.addEventListener('click', stop(() => stage.zoom(1 / 1.35)));
el.zoomFit.addEventListener('click', stop(() => stage.reset()));
