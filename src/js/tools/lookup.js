/**
 * 截图查字
 *
 * 一条和反混淆同源的管线，只是两头换了：
 *   反混淆是「已知字体、不知道字」——把字体的每个码点拿去和候选字比；
 *   这里    是「已知字的图像、不知道字」——把图上那一格拿去和候选字比。
 *
 * 所以比对部分直接复用 core/glyph-ocr.js（内部还是 font-decode-match 那三档收窄），
 * 图片进格子走 core/image-grid.js，候选字渲染走 canvas + 系统字体。
 * 候选索引 6000+ 字建一次要两三秒，建完存 IndexedDB，换张图直接查。
 */

import { gridFromSource, GRID_OUT } from '../core/image-grid.js';
import { buildGlyphIndex, matchGlyphGrid } from '../core/glyph-ocr.js';
import { createCanvasRenderer } from '../core/font-decode.js';
import { gb2312Chars, gb2312Symbols } from '../core/gb2312.js';
import { idbGet, idbSet } from '../core/fp-store.js';
import { $, escHtml, copyText, toast } from '../core/dom.js';

const ASCII = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,;:!?()[]{}<>+-*/%&@#\'"\\|~';

const state = {
  img: null,          // ImageBitmap / HTMLImageElement
  grid: null,
  index: null,
  indexKey: '',
  building: false
};

const el = {
  imgInput: $('imgInput'),
  pickBtn: $('pickBtn'),
  pasteBtn: $('pasteBtn'),
  clearBtn: $('clearBtn'),
  drop: $('dropZone'),
  preview: $('preview'),
  invert: $('invert'),
  thr: $('thr'),
  thrVal: $('thrVal'),
  family: $('family'),
  gridCv: $('gridCv'),
  srcCv: $('srcCv'),
  candList: $('candList'),
  candHint: $('candHint'),
  combo: $('combo'),
  copyCombo: $('copyCombo'),
  poolHint: $('poolHint'),
  paramHint: $('paramHint')
};

/* ---------- 图片 ---------- */

async function loadImageFromFile(file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('这不是图片');
  if (typeof createImageBitmap === 'function') return createImageBitmap(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片读不了'));
    img.src = URL.createObjectURL(file);
  });
}

async function setImage(file) {
  try {
    state.img = await loadImageFromFile(file);
    const url = URL.createObjectURL(file);
    el.preview.src = url;
    el.preview.hidden = false;
    el.drop.classList.add('has-img');
    el.clearBtn.hidden = false;
    drawSource();
    await refresh();
  } catch (e) {
    toast(e.message, true);
  }
}

function drawSource() {
  const cv = el.srcCv;
  const ctx = cv.getContext('2d');
  const w = state.img.width || state.img.naturalWidth;
  const h = state.img.height || state.img.naturalHeight;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  const s = Math.min(cv.width / w, cv.height / h);
  const dw = w * s;
  const dh = h * s;
  ctx.drawImage(state.img, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
}

function drawGrid() {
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

/* ---------- 候选池 ---------- */

function poolChars() {
  const set = new Set();
  for (const c of gb2312Chars(1)) set.add(c);
  for (const c of gb2312Chars(2)) set.add(c);
  for (const c of gb2312Symbols()) set.add(c);
  for (const c of ASCII) set.add(c);
  return [...set];
}

async function ensureIndex() {
  const family = el.family.value.trim() || 'sans-serif';
  const key = `ocr|v1|${family}`;
  if (state.index && state.indexKey === key) return state.index;
  if (state.building) return null;
  state.building = true;

  // 先看缓存：整包（字符表 + 三套向量）直接搬回来，省掉 6000 多次 fillText
  const cached = await idbGet(key);
  if (cached && cached.chars && cached.count) {
    state.index = cached;
    state.indexKey = key;
    state.building = false;
    el.poolHint.textContent = `候选池 ${cached.count.toLocaleString()} 字（本地缓存）`;
    return cached;
  }

  const chars = poolChars();
  if (!chars.length) {
    state.building = false;
    throw new Error('当前浏览器拿不到 GBK 解码表，候选池建不起来');
  }
  el.poolHint.textContent = `正在准备候选池：0 / ${chars.length}`;
  const render = createCanvasRenderer({ family });
  const index = await buildGlyphIndex(chars, render, {
    onProgress: (done, total) => {
      el.poolHint.textContent = `正在准备候选池：${done.toLocaleString()} / ${total.toLocaleString()}`;
    },
    onYield: () => new Promise((r) => setTimeout(r, 0))
  });
  state.index = index;
  state.indexKey = key;
  state.building = false;
  el.poolHint.textContent = `候选池 ${index.count.toLocaleString()} 字（刚建好，已存本地）`;
  idbSet(key, index);
  return index;
}

/* ---------- 查询 ---------- */

let queryToken = 0;

async function refresh() {
  if (!state.img) return;
  const token = ++queryToken;
  const thr = Number(el.thr.value);
  state.grid = gridFromSource(state.img, { invert: el.invert.checked, threshold: thr });
  drawGrid();
  if (!state.grid) {
    el.candList.innerHTML = '<div class="dict-empty">图里没找到墨迹，调一下阈值或勾上反色</div>';
    el.candHint.textContent = '—';
    return;
  }

  let index;
  try {
    index = await ensureIndex();
  } catch (e) {
    el.candList.innerHTML = `<div class="dict-empty">${escHtml(e.message)}</div>`;
    return;
  }
  if (!index || token !== queryToken) return;

  const t0 = performance.now();
  const hits = matchGlyphGrid(state.grid, index, { top: 12 });
  const ms = Math.round(performance.now() - t0);

  if (!hits.length) {
    el.candList.innerHTML = '<div class="dict-empty">没找到相近的字</div>';
    el.candHint.textContent = '—';
    return;
  }
  el.candHint.textContent = `前 ${hits.length} 名 · ${ms}ms`;
  el.candList.innerHTML = hits.map((h, i) => {
    const pctText = Math.round(h.score * 100);
    return `<button class="cand-row${i === 0 ? ' is-best' : ''}" type="button" data-ch="${escHtml(h.char)}">
      <span class="cand-ch">${escHtml(h.char)}</span>
      <span class="cand-meta"><b>U+${h.char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}</b>
        <span class="cand-score">${h.score.toFixed(3)}</span></span>
      <span class="meter"><i style="width:${Math.max(2, pctText)}%"></i></span>
    </button>`;
  }).join('');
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

el.drop.addEventListener('click', () => el.pickBtn.click());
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

el.clearBtn.addEventListener('click', () => {
  state.img = null;
  state.grid = null;
  el.preview.hidden = true;
  el.preview.removeAttribute('src');
  el.drop.classList.remove('has-img');
  el.clearBtn.hidden = true;
  el.candList.innerHTML = '<div class="dict-empty">先给一张字图</div>';
  el.candHint.textContent = '—';
  const g = el.gridCv.getContext('2d');
  g.clearRect(0, 0, el.gridCv.width, el.gridCv.height);
  const s = el.srcCv.getContext('2d');
  s.clearRect(0, 0, el.srcCv.width, el.srcCv.height);
});

let thrTimer = 0;
el.thr.addEventListener('input', () => {
  el.thrVal.textContent = Number(el.thr.value).toFixed(2);
  clearTimeout(thrTimer);
  thrTimer = setTimeout(refresh, 160);
});
el.invert.addEventListener('change', refresh);
el.family.addEventListener('change', () => {
  // 换参考字体就得重建索引，旧的不复用
  state.index = null;
  state.indexKey = '';
  refresh();
});

el.candList.addEventListener('click', (e) => {
  const row = e.target.closest('.cand-row');
  if (!row) return;
  el.combo.value += row.dataset.ch;
  copyText(row.dataset.ch, () => toast(`已复制「${row.dataset.ch}」`), null);
});

el.copyCombo.addEventListener('click', () => {
  if (!el.combo.value) return;
  copyText(el.combo.value, () => toast('已复制'), () => toast('复制失败', true));
});