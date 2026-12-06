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

import { gridFromImageData, GRID_OUT } from '../font/grid.js';
import { buildGlyphIndex, matchGlyphGrid } from '../font/glyph-ocr.js';
import { createCanvasRenderer } from '../font/font-decode.js';
import { gb2312Chars, gb2312Symbols } from '../core/gb2312.js';
import { idbGet, idbSet } from '../core/fp-store.js';
import { $, escHtml, copyText } from '../core/dom.js';
import { toast, bindFilePicker } from './page-kit.js';
import { createCropStage, cropCanvas } from './crop-box.js';

const ASCII = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,;:!?()[]{}<>+-*/%&@#\'"\\|~';

const state = {
  img: null,          // ImageBitmap / HTMLImageElement，原图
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
  empty: $('emptyHint'),
  stageWrap: $('stageWrap'),
  stage: $('stageCv'),
  overlay: $('cropCv'),
  divideSec: $('divideSec'),
  divideSel: $('divideSel'),
  resetBox: $('resetBox'),
  zoomIn: $('zoomIn'),
  zoomOut: $('zoomOut'),
  zoomFit: $('zoomFit'),
  invert: $('invert'),
  thr: $('thr'),
  thrVal: $('thrVal'),
  family: $('family'),
  familyChips: $('familyChips'),
  autoFamily: $('autoFamily'),
  familyHint: $('familyHint'),
  gridCv: $('gridCv'),
  srcCv: $('srcCv'),
  candList: $('candList'),
  candHint: $('candHint'),
  combo: $('combo'),
  copyCombo: $('copyCombo'),
  poolHint: $('poolHint'),
  paramHint: $('paramHint')
};

/** 取字舞台：框固定，滚轮缩放、拖动平移图片 */
const stage = createCropStage({
  canvas: el.stage,
  overlay: el.overlay,
  divide: 3,
  color: '#5b6cf9',
  onChange: () => { drawSource(); refresh(); }
});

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
    const img = await loadImageFromFile(file);
    const w = img.width || img.naturalWidth;
    const h = img.height || img.naturalHeight;
    if (!w || !h) throw new Error('图片尺寸读不出来');

    state.img = img;
    el.empty.hidden = true;
    el.stageWrap.hidden = false;
    el.drop.classList.add('has-img');
    el.clearBtn.hidden = false;
    el.divideSec.hidden = false;
    el.resetBox.hidden = false;

    stage.load(img);
    drawSource();
    await refresh();
  } catch (e) {
    toast(e.message, true);
  }
}

/** 框里那块原图 */
function cropPixels() {
  const r = stage.imageRect;
  if (!r || !state.img) return null;
  const cv = cropCanvas(state.img, r);
  return cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cv.width, cv.height);
}

function drawSource() {
  const cv = el.srcCv;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  const r = stage.imageRect;
  if (!r || !state.img) return;
  const crop = cropCanvas(state.img, r, 512);
  const s = Math.min(cv.width / crop.width, cv.height / crop.height);
  const dw = crop.width * s;
  const dh = crop.height * s;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(crop, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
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

/* ---------- 参考字族 ---------- */

/**
 * 一张截图是什么字族，直接决定分数的上限：
 * 细宋体的「排」拿雅黑去比，Top1 是「绯」0.56；换成宋体再比，Top1 就是「排」0.91。
 * 所以除了让人自己换，还给一条「自动试一轮」——四个常用字族各建一份索引，
 * 取 Top1 分数最高的那个当参考，索引都进 IndexedDB，点第二次是秒回。
 */
const FAMILIES = [
  { label: '黑体', family: 'Microsoft YaHei, PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, sans-serif' },
  { label: '宋体', family: 'SimSun, STSong, Songti SC, serif' },
  { label: '楷体', family: 'KaiTi, STKaiti, Kaiti SC, serif' },
  { label: '仿宋', family: 'FangSong, STFangsong, serif' }
];

function familyLabel(value) {
  const hit = FAMILIES.find((f) => f.family === value.trim());
  if (hit) return hit.label;
  const first = value.split(',')[0].trim();
  return first || '无衬线';
}

function syncChips() {
  const cur = el.family.value.trim();
  for (const chip of el.familyChips.querySelectorAll('.chip')) {
    chip.classList.toggle('is-active', chip.dataset.family === cur);
  }
}

/** 四个字族各跑一次，取 Top1 分数最高的那个 */
async function tryFamilies() {
  if (!state.img || !state.grid) {
    toast('先给一张字图', true);
    return;
  }
  el.autoFamily.disabled = true;
  const rounds = [];
  try {
    for (const f of FAMILIES) {
      el.familyHint.textContent = `正在试 ${f.label}…（第一次用得现建候选池，约两三秒）`;
      let idx = null;
      try {
        idx = await ensureIndex(f.family);
      } catch (e) {
        rounds.push({ ...f, score: -1, char: '建不起来' });
        continue;
      }
      if (!idx) continue;
      const top = matchGlyphGrid(state.grid, idx, { top: 1 });
      rounds.push({ ...f, score: top.length ? top[0].score : -1, char: top.length ? top[0].char : '—' });
    }
  } finally {
    el.autoFamily.disabled = false;
  }

  const ok = rounds.filter((r) => r.score >= 0).sort((a, b) => b.score - a.score);
  if (!ok.length) {
    el.familyHint.textContent = '几个字族都没跑通，手动选一个再试';
    return;
  }
  const best = ok[0];
  el.familyHint.textContent = `字族对照：${ok.map((r) => `${r.label}「${r.char}」${(r.score * 100).toFixed(0)}%`).join(' · ')} → 用${best.label}`;
  el.family.value = best.family;
  syncChips();
  await refresh();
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

async function ensureIndex(family) {
  const fam = family || el.family.value.trim() || 'sans-serif';
  const key = `ocr|v1|${fam}`;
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
  const render = createCanvasRenderer({ family: fam });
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

  // 只取框里那块。框是正方形，缩放不会把字压扁，格子里也就不会混进邻字
  const px = cropPixels();
  state.grid = px ? gridFromImageData(px.data, px.width, px.height, {
    invert: el.invert.checked,
    threshold: thr
  }) : null;
  drawGrid();
  if (!state.grid) {
    el.candList.innerHTML = '<div class="dict-empty">框里没找到墨迹：把框挪到字上，或调一下阈值</div>';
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
  el.candHint.textContent = `${familyLabel(el.family.value)} · 前 ${hits.length} 名 · ${ms}ms`;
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

bindFilePicker({
  input: el.imgInput,
  buttons: [el.pickBtn],
  dropZone: el.drop,
  onFile: setImage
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
  el.stageWrap.hidden = true;
  el.empty.hidden = false;
  el.drop.classList.remove('has-img');
  el.clearBtn.hidden = true;
  el.divideSec.hidden = true;
  el.resetBox.hidden = true;
  el.candList.innerHTML = '<div class="dict-empty">先给一张字图</div>';
  el.candHint.textContent = '—';
  const g = el.gridCv.getContext('2d');
  g.clearRect(0, 0, el.gridCv.width, el.gridCv.height);
  const s = el.srcCv.getContext('2d');
  s.clearRect(0, 0, el.srcCv.width, el.srcCv.height);
});

/* 缩放按钮也在 dropZone 附近，点它别让页面去弹文件选择框 */
const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
el.divideSel.addEventListener('change', () => stage.setDivide(Number(el.divideSel.value)));
el.resetBox.addEventListener('click', stop(() => stage.reset()));
el.zoomIn.addEventListener('click', stop(() => stage.zoom(1.35)));
el.zoomOut.addEventListener('click', stop(() => stage.zoom(1 / 1.35)));
el.zoomFit.addEventListener('click', stop(() => stage.reset()));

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
  syncChips();
  refresh();
});
el.familyChips.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  el.family.value = chip.dataset.family;
  state.index = null;
  state.indexKey = '';
  syncChips();
  el.familyHint.textContent = `参考字体换成${chip.textContent.trim()}了`;
  refresh();
});
el.autoFamily.addEventListener('click', tryFamilies);
syncChips();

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