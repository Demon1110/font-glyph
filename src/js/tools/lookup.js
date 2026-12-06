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
import { matchGlyphGrid } from '../font/glyph-ocr.js';
import { $, escHtml, copyText } from '../core/dom.js';
import { toast, bindFilePicker } from './page-kit.js';
import { createCropStage, cropCanvas } from './crop-box.js';
import { FAMILIES, familyLabel, getCharIndex } from './char-index.js';
import { createStore, localPersist } from '../core/signal.js';
import { bindAll } from '../core/bind.js';

const state = {
  img: null,          // ImageBitmap / HTMLImageElement，原图
  grid: null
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
  resetBox: $('resetBox'),
  zoomIn: $('zoomIn'),
  zoomOut: $('zoomOut'),
  zoomFit: $('zoomFit'),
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

/**
 * 四项配置：分格、反色、墨迹阈值、参考字体。
 * 参考字体默认值取输入框里那串，页面改了就跟着变，不用在这儿再抄一份。
 */
const cfg = createStore({
  divide: 3,
  invert: false,
  thr: 0.12,
  family: el.family.value
}, { persist: localPersist('lookup:settings'), version: 1 });

/** 取字舞台：框固定，滚轮缩放、拖动平移图片 */
const stage = createCropStage({
  canvas: el.stage,
  overlay: el.overlay,
  divide: cfg.get('divide'),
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
 * 所以除了让人自己换，还给一条「自动试一轮」——四个常用字族各跑一次，
 * 取 Top1 分数最高的那个当参考，索引都进 IndexedDB，点第二次是秒回。
 * 四档字族与索引实现都在 tools/char-index.js，字体侦探也吃这一份。
 */
function syncChips() {
  const cur = cfg.get('family').trim();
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
  const line = `字族对照：${ok.map((r) => `${r.label}「${r.char}」${(r.score * 100).toFixed(0)}%`).join(' · ')}`;
  // 两档打平时不替人做主：这种差距往往来自框里留白多，换哪档都可能不对
  if (ok.length > 1 && best.score - ok[1].score < 0.03) {
    el.familyHint.textContent = `${line}；${best.label}和${ok[1].label}几乎打平，两档都点点看，或者先把框放大到只装一个字`;
    await refresh();     // 不切字族，但仍要按当前字族重算一次，把候选池那行写回当前档
    return;
  }
  el.familyHint.textContent = `${line} → 用${best.label}`;
  quiet = true;
  cfg.set('family', best.family);
  quiet = false;
  syncChips();
  await refresh();
}

/* ---------- 候选池 ---------- */

/**
 * 候选池与索引本身在 tools/char-index.js，跟字体侦探共用一份；
 * 这里只负责把进度写到页面上。
 */
async function ensureIndex(family) {
  const fam = family || cfg.get('family').trim() || 'sans-serif';
  const cachedNow = `候选池 ${fam.split(',')[0].trim()} 字族`;
  el.poolHint.textContent = `${cachedNow}：正在准备…`;
  const index = await getCharIndex(fam, {
    onProgress: (done, total) => {
      el.poolHint.textContent = `正在准备候选池：${done.toLocaleString()} / ${total.toLocaleString()}`;
    }
  });
  el.poolHint.textContent = `候选池 ${index.count.toLocaleString()} 字 · ${familyLabel(fam)}`;
  return index;
}

/* ---------- 查询 ---------- */

let queryToken = 0;

async function refresh() {
  if (!state.img) return;
  const token = ++queryToken;
  const thr = cfg.get('thr');

  // 只取框里那块。框是正方形，缩放不会把字压扁，格子里也就不会混进邻字
  const px = cropPixels();
  state.grid = px ? gridFromImageData(px.data, px.width, px.height, {
    invert: cfg.get('invert'),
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
  el.candHint.textContent = `${familyLabel(cfg.get('family'))} · 前 ${hits.length} 名 · ${ms}ms`;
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
el.resetBox.addEventListener('click', stop(() => stage.reset()));
el.zoomIn.addEventListener('click', stop(() => stage.zoom(1.35)));
el.zoomOut.addEventListener('click', stop(() => stage.zoom(1 / 1.35)));
el.zoomFit.addEventListener('click', stop(() => stage.reset()));

/**
 * 控件 → 配置值交给 bindAll，这里只写「变了之后做什么」。
 * 阈值拖的时候要节流，别的改了就立刻重查；参考字体换了，char-index 按字族缓存，换回来不用重跑。
 */
let thrTimer = 0;
let quiet = false;   // 调用方自己会 refresh 时置上，免得重跑两遍

bindAll(document.body, cfg, {
  // 阈值一直是两位小数，跟滑块步长 0.02 对齐
  format: { thr: (v) => Number(v).toFixed(2) }
});
cfg.subscribe((keys) => {
  if (quiet) return;
  if (keys.includes('divide')) {
    stage.setDivide(cfg.get('divide'));
    return;
  }
  if (keys.includes('thr')) {
    clearTimeout(thrTimer);
    thrTimer = setTimeout(refresh, 160);
    return;
  }
  if (keys.includes('family')) syncChips();
  refresh();
});

el.familyChips.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  cfg.set('family', chip.dataset.family);
  el.familyHint.textContent = `参考字体换成${chip.textContent.trim()}了`;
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