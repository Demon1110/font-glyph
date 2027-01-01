/**
 * 数织识别页控制器：读图 → 检测网格 → 切分数字 → 字体模板匹配 → 填线索 → 求解 → 画答案。
 * 识别与求解的纯逻辑都在 nonogram-scan-core.js，这里只负责 DOM 与 canvas。
 */

import { $, escHtml, copyText, downloadBlob, toast } from '../../src/js/core/dom.js';
import {
  analyzeImage,
  toGray,
  glyphFeature,
  glyphDistance,
  parseClue,
  formatClue,
  spanLength,
  solvePuzzle,
  diagnose,
  suggestClue,
  BLACK
} from './nonogram-scan-core.js';

/* ============================ 常量 ============================ */

/** 处理前先把图缩到最长边 1600，识别精度几乎不变，速度快很多 */
const MAX_SIDE = 1600;
/** 与次优模板距离差小于这个值就算「识别不确定」，输入框标黄 */
const LOW_MARGIN = 0.09;
/** 行/列上限 */
const MAX_GRID = 50;

/** 模板渲染参数 */
const TPL_CELL = 56;
const TPL_FONT = 40;
const TPL_SCALE = 5;

/** 覆盖常见网页与系统字体；实测这几个字体族对截图里的数字命中率最高 */
const FONT_STACKS = [
  'Arial', 'Verdana', 'Tahoma', 'Calibri', 'Consolas',
  'Segoe UI', 'Georgia', 'Times New Roman'
];
const FONT_WEIGHTS = ['400', '700'];

/** 内置示例题（15×15，唯一解），用来验证页面本身没坏 */
const SAMPLE = {
  rows: [[2, 5], [3, 4], [1, 1, 2, 2], [3, 3, 1], [7, 2], [7, 2], [4, 3], [3, 1, 1], [3, 4], [3, 3], [8], [1, 6], [1, 6], [2, 8], [3, 8]],
  cols: [[9, 4], [2, 6, 2], [8, 1], [3, 2], [3, 3], [3, 4], [3, 3], [5], [3, 5], [3, 5], [2, 2, 3], [2, 2, 2], [1, 4, 2], [1, 1, 3, 1, 2], [1, 5, 2]]
};

/* ============================ 状态 ============================ */

const state = {
  /** analyzeImage 的完整结果（含 mask / 网格几何 / 数字框） */
  analysis: null,
  /** 缩放后的处理图与缩回原图的比例 */
  processedWidth: 0,
  processedHeight: 0,
  /** 行列线索（数组形式） */
  rowClues: [],
  colClues: [],
  /** 识别不确定的行列，key 形如 row-3 */
  lowKeys: new Set(),
  /** 求解结果 */
  solveInfo: null,
  /** 定位到的可疑线索 */
  suspects: [],
  /** 当前渲染的答案 canvas 尺寸 */
  answerSize: { w: 0, h: 0 }
};

let templates = null;

/* ============================ 字体模板 ============================ */

/** 在 mask 的子区域内找墨迹包围盒 */
function inkBoxIn(mask, stride, x0, y0, bw, bh) {
  let minX = Infinity;
  let maxX = -1;
  let minY = Infinity;
  let maxY = -1;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      if (mask[(y0 + y) * stride + (x0 + x)]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: x0 + minX, y: y0 + minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * 用 12 种字体/字重组合、每种渲染 0~9，生成匹配模板。
 * 数织界面字体五花八门（尤其「1」有的带底座横线、有的只有一竖），
 * 单字体模板很容易把 1 认成 2、把 6 认成 5，多字体取最近者才稳。
 */
function buildTemplates() {
  if (templates) return templates;
  const canvas = document.createElement('canvas');
  canvas.width = TPL_CELL * TPL_SCALE;
  canvas.height = TPL_CELL * 2;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const out = [];

  for (let f = 0; f < FONT_STACKS.length; f++) {
    for (let s = 0; s < FONT_WEIGHTS.length; s++) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#000000';
      ctx.font = `${FONT_WEIGHTS[s]} ${TPL_FONT}px ${FONT_STACKS[f]}, sans-serif`;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      for (let d = 0; d <= 9; d++) {
        const cx = (d % TPL_SCALE) * TPL_CELL;
        const cy = Math.floor(d / TPL_SCALE) * TPL_CELL;
        ctx.fillText(String(d), cx + 7, cy + 5);
      }

      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const w = canvas.width;
      const h = canvas.height;
      const mask = new Uint8Array(w * h);
      for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
        const lum = (imgData.data[p] * 77 + imgData.data[p + 1] * 150 + imgData.data[p + 2] * 29) >> 8;
        mask[i] = lum < 128 ? 1 : 0;
      }

      for (let d = 0; d <= 9; d++) {
        const box = inkBoxIn(mask, w, (d % TPL_SCALE) * TPL_CELL, Math.floor(d / TPL_SCALE) * TPL_CELL, TPL_CELL, TPL_CELL);
        if (!box || box.w < 2 || box.h < 4) continue;
        out.push({
          digit: d,
          feature: glyphFeature(mask, w, h, box, 10, 14),
          ratio: box.w / box.h
        });
      }
    }
  }

  templates = out;
  return out;
}

/** 对单个墨迹块做识别，返回 { digit, margin } —— margin 是冠军与亚军的差距 */
function identify(feature, ratio) {
  const tpl = buildTemplates();
  const best = new Map();
  for (const t of tpl) {
    const d = glyphDistance(feature, t.feature, ratio, t.ratio);
    const cur = best.get(t.digit);
    if (cur === undefined || d < cur) best.set(t.digit, d);
  }
  const arr = [...best.entries()].sort((a, b) => a[1] - b[1]);
  if (!arr.length) return { digit: 0, margin: 0 };
  return {
    digit: arr[0][0],
    margin: arr.length > 1 ? arr[1][1] - arr[0][1] : 1
  };
}

/* ============================ 手动框选 ============================ */

/** 当前裁剪区（原图坐标）；null 表示整图识别 */
let cropRect = null;
/** 拖拽起点（原图坐标）；null 表示没在拖 */
let dragFrom = null;
/** 最近一次指针位置，pointerup 没带坐标时兜底 */
let lastEv = null;

function clampNum(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function setCropTip(text) {
  $('cropTip').textContent = text;
}

/** 屏幕坐标转原图坐标：canvas 是拉伸显示的，不能直接用 offsetX */
function toNatural(ev) {
  const img = $('shot');
  const rect = img.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  return {
    x: clampNum((ev.clientX - rect.left) / rect.width * nw, 0, nw),
    y: clampNum((ev.clientY - rect.top) / rect.height * nh, 0, nh)
  };
}

/** 起点和当前点 → 规范化矩形 */
function dragRect(ev) {
  if (!dragFrom) return null;
  const p = toNatural(ev);
  if (!p) return null;
  return {
    x: Math.min(dragFrom.x, p.x),
    y: Math.min(dragFrom.y, p.y),
    w: Math.abs(p.x - dragFrom.x),
    h: Math.abs(p.y - dragFrom.y)
  };
}

/**
 * 框选往外扩一点。用户习惯贴着网格边拖，正好切在线上会把边框切掉半条，
 * 识别就少一条线；扩 5%（4~32px）既保住边线，也不至于把界面别的东西框进来。
 */
function padRect(r, img) {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  const pad = Math.round(clampNum(Math.min(r.w, r.h) * 0.05, 4, 32));
  const x = Math.max(0, r.x - pad);
  const y = Math.max(0, r.y - pad);
  return {
    x,
    y,
    w: Math.min(nw, r.x + r.w + pad) - x,
    h: Math.min(nh, r.y + r.h + pad) - y
  };
}

function syncSelectorSize() {
  const img = $('shot');
  const c = $('selector');
  if (!img.naturalWidth) return;
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  c.style.width = `${img.clientWidth}px`;
  c.style.height = `${img.clientHeight}px`;
}

/** 画选框：框外压暗，框线白+青双层描边，深浅底色都看得见 */
function drawSelector() {
  const img = $('shot');
  const c = $('selector');
  if (!img.naturalWidth || !c.width) return;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);

  const r = dragFrom && lastEv ? dragRect(lastEv) : cropRect;
  if (!r || r.w < 1 || r.h < 1) return;

  const k = c.width / Math.max(1, img.clientWidth);
  ctx.beginPath();
  ctx.rect(0, 0, c.width, c.height);
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.32)';
  ctx.fill('evenodd');

  ctx.lineWidth = Math.max(3, 3 * k);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.lineWidth = Math.max(1.5, 1.6 * k);
  ctx.strokeStyle = 'rgba(15, 155, 168, 0.95)';
  ctx.strokeRect(r.x, r.y, r.w, r.h);
}

/** 重新回到「等用户拖框」的状态 */
function enterCropMode() {
  cropRect = null;
  dragFrom = null;
  lastEv = null;
  const sel = $('selector');
  sel.classList.remove('is-idle');
  syncSelectorSize();
  drawSelector();
  setCropTip('拖动框住题目区域，松手自动识别');
}

/** 识别完成后把框锁住，只留轮廓；要改范围就点「重新框选」 */
function lockSelector(crop) {
  cropRect = crop;
  const sel = $('selector');
  sel.classList.add('is-idle');
  drawSelector();
}

function clearSelector() {
  const sel = $('selector');
  const ctx = sel.getContext('2d');
  if (sel.width) ctx.clearRect(0, 0, sel.width, sel.height);
}

function bindSelector() {
  const sel = $('selector');

  const finish = (ev) => {
    if (!dragFrom) return;
    const img = $('shot');
    const r = dragRect(ev) || (lastEv ? dragRect(lastEv) : null);
    dragFrom = null;
    lastEv = null;

    if (!r || r.w < 12 || r.h < 12 || r.w * r.h < img.naturalWidth * img.naturalHeight * 0.01) {
      drawSelector();
      setCropTip('框太小了，把网格和两旁线索一起框进来');
      return;
    }

    const crop = padRect(r, img);
    lockSelector(crop);
    setCropTip(`框选区 ${Math.round(crop.w)}×${Math.round(crop.h)}，正在识别`);
    recognize(img, crop);
  };

  sel.addEventListener('pointerdown', (ev) => {
    if (sel.classList.contains('is-idle')) return;
    if (!toNatural(ev)) return;
    ev.preventDefault();
    dragFrom = toNatural(ev);
    lastEv = ev;
    try {
      sel.setPointerCapture(ev.pointerId);
    } catch {
      /* 个别浏览器不支持捕获，事件照样冒到 canvas 上 */
    }
    setCropTip('松手就开始识别');
  });

  sel.addEventListener('pointermove', (ev) => {
    if (!dragFrom) return;
    ev.preventDefault();
    lastEv = ev;
    drawSelector();
  });

  sel.addEventListener('pointerup', finish);
  sel.addEventListener('pointercancel', () => {
    dragFrom = null;
    lastEv = null;
    drawSelector();
  });
}

/* ============================ 读图与识别 ============================ */

function onFile(file) {
  if (!file || !/^image\//.test(file.type)) {
    toast($('toast'), '请选择图片文件', true);
    return;
  }
  const url = URL.createObjectURL(file);
  const img = $('shot');
  img.onload = () => {
    URL.revokeObjectURL(url);
    $('dropEmpty').hidden = true;
    $('shotWrap').hidden = false;
    $('cropBar').hidden = false;
    $('dropZone').classList.add('is-filled');
    $('manualBox').hidden = true;
    $('cardClues').hidden = true;
    $('cardAnswer').hidden = true;
    // 图片已经有尺寸，同步就能把两层 canvas 对齐；
    // 个别环境首帧 layout 还没到位（clientWidth 为 0），再等一帧兜一次
    enterCropMode();
    if (!img.clientWidth) requestAnimationFrame(() => enterCropMode());
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    toast($('toast'), '这张图片读不出来，换一张试试', true);
  };
  img.src = url;
}

/**
 * 把裁剪区（或整图）画进处理画布做识别，并把坐标换算信息挂到返回的 analysis 上。
 * analysis.originX/originY 是裁剪区在原图里的左上角，analysis.scaleK 是处理图→原图的缩放。
 */
function analyzeCrop(img, crop) {
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  const sx = crop ? crop.x : 0;
  const sy = crop ? crop.y : 0;
  const sw = crop ? crop.w : naturalW;
  const sh = crop ? crop.h : naturalH;

  const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // 先铺白：有的截图带透明通道，不铺白会被当成黑
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);

  const gray = toGray(ctx.getImageData(0, 0, w, h).data, w, h);
  const analysis = analyzeImage(gray, w, h);
  analysis.pixelWidth = w;
  analysis.pixelHeight = h;
  analysis.originX = sx;
  analysis.originY = sy;
  analysis.scaleK = sw / w;
  return analysis;
}

/**
 * 框选切到网格时的补救框：某条裁剪边离网格外框不足半格，就当作「切在里面了」，
 * 把那条边向外推一格多一点。没有需要修的边就返回 null。
 */
function edgeFix(a, crop, naturalW, naturalH) {
  const g = a.grid;
  const k = a.scaleK;
  const gridLeft = a.originX + g.x0 * k;
  const gridTop = a.originY + g.y0 * k;
  const gridRight = a.originX + (g.x0 + g.cols * g.stepX) * k;
  const gridBottom = a.originY + (g.y0 + g.rows * g.stepY) * k;
  const dx = g.stepX * k;
  const dy = g.stepY * k;

  const x0 = crop.x;
  const y0 = crop.y;
  const x1 = crop.x + crop.w;
  const y1 = crop.y + crop.h;

  let nx0 = x0;
  let ny0 = y0;
  let nx1 = x1;
  let ny1 = y1;

  // 左/上侧通常还有线索数字，离得远不会触发；主要是右/下侧
  if (x0 > 0 && gridLeft - x0 < dx * 0.5) nx0 = Math.max(0, gridLeft - dx * 1.2);
  if (y0 > 0 && gridTop - y0 < dy * 0.5) ny0 = Math.max(0, gridTop - dy * 1.2);
  if (x1 < naturalW && x1 - gridRight < dx * 0.5) nx1 = Math.min(naturalW, gridRight + dx * 1.2);
  if (y1 < naturalH && y1 - gridBottom < dy * 0.5) ny1 = Math.min(naturalH, gridBottom + dy * 1.2);

  if (nx0 === x0 && ny0 === y0 && nx1 === x1 && ny1 === y1) return null;
  return { x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0 };
}

/**
 * 主识别流程。
 * crop 是原图坐标里的裁剪区（框选结果）；不传就识别整张图。
 * 只把框里那一块画进处理画布，页面顶栏、工具栏、旁边的聊天记录都不会进识别。
 */
function recognize(img, crop) {
  const t0 = performance.now();
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (!naturalW || !naturalH) {
    toast($('toast'), '图片还没加载完', true);
    return;
  }

  let analysis = analyzeCrop(img, crop);
  let usedCrop = crop;

  // 框选时最常见的失败原因不是「框太大」，而是「框小了一点点」：
  // 贴着网格边拖，最后一行/列被切在框外，识别出来就少一行。
  // 认出网格后先看有没有哪条边离网格线太近，有就把那条边推出去再试一次，
  // 只有结果更完整（行列数变多）才采用。
  if (crop && analysis.ok) {
    const fix = edgeFix(analysis, crop, naturalW, naturalH);
    if (fix) {
      const alt = analyzeCrop(img, fix);
      if (alt.ok && alt.grid.rows * alt.grid.cols > analysis.grid.rows * analysis.grid.cols) {
        analysis = alt;
        usedCrop = fix;
      }
    }
  }

  const w = analysis.pixelWidth;
  const h = analysis.pixelHeight;

  state.processedWidth = w;
  state.processedHeight = h;

  if (!analysis.ok) {
    state.analysis = null;
    state.rowClues = [];
    state.colClues = [];
    $('cardClues').hidden = true;
    $('cardAnswer').hidden = true;
    // 解锁框选：让用户换个范围再试，比直接退回手动录入顺手
    const sel = $('selector');
    sel.classList.remove('is-idle');
    cropRect = null;
    drawSelector();
    setCropTip('没认出网格：把框收紧到只有数字和网格，或点「整图识别」');
    $('manualBox').hidden = false;
    toast($('toast'), analysis.reason || '没认出网格，换个框选范围试试', true);
    return;
  }

  state.analysis = analysis;
  state.lowKeys = new Set();

  // 先记下每条线里最不可靠的那个数字的 margin，最后统一判定要不要标黄。
  // 截图里的字体常常不在模板字体族内，整图的 margin 都会普遍偏低，
  // 用固定阈值会把一大半线索标黄，真正的疑点反而被淹没，所以阈值按整图中位数自适应。
  const lineStats = [];

  const readLine = (boxes, type, index) => {
    const digits = [];
    let minMargin = 1;
    for (const box of boxes) {
      const feature = glyphFeature(analysis.mask, w, h, box, 10, 14);
      const r = identify(feature, box.w / box.h);
      digits.push(r.digit);
      if (r.margin < minMargin) minMargin = r.margin;
    }
    lineStats.push({ key: `${type}-${index}`, minMargin });
    return digits;
  };

  state.rowClues = analysis.rowBoxes.map((boxes, i) => readLine(boxes, 'row', i));
  state.colClues = analysis.colBoxes.map((boxes, i) => readLine(boxes, 'col', i));

  const margins = lineStats.map((s) => s.minMargin).sort((a, b) => a - b);
  const medMargin = margins.length ? margins[Math.floor(margins.length / 2)] : 1;
  const lowThr = Math.max(0.02, Math.min(LOW_MARGIN, medMargin * 0.5));
  for (const s of lineStats) {
    if (s.minMargin < lowThr) state.lowKeys.add(s.key);
  }

  const ms = performance.now() - t0;
  $('clueHint').textContent = `识别到 ${analysis.grid.rows}×${analysis.grid.cols}，用时 ${ms.toFixed(0)}ms，数字可以直接改`;
  $('cardClues').hidden = false;
  $('cardAnswer').hidden = true;

  renderClues();
  drawOverlay();

  const lowCount = state.lowKeys.size;
  if (lowCount) toast($('toast'), `识别完成，有 ${lowCount} 条线索把握不大（标黄），建议核对`);
  else toast($('toast'), `识别完成：${analysis.grid.rows}×${analysis.grid.cols}，${ms.toFixed(0)}ms`);

  setCropTip(usedCrop
    ? `框选区 ${Math.round(usedCrop.w)}×${Math.round(usedCrop.h)}${usedCrop !== crop ? '（自动外扩）' : ''} → 识别出 ${analysis.grid.rows}×${analysis.grid.cols}`
    : `整图识别 → ${analysis.grid.rows}×${analysis.grid.cols}`);

  solve();
}

/* ============================ 线索表格 ============================ */

function clueItem(type, index, clue) {
  const key = `${type}-${index}`;
  const cls = ['sc-clue'];
  if (state.lowKeys.has(key)) cls.push('is-low');
  if (state.suspects.some((s) => s.type === type && s.index === index)) cls.push('is-suspect');
  return `<label class="${cls.join(' ')}" data-key="${key}">
    <b>${index + 1}</b>
    <input type="text" data-type="${type}" data-index="${index}"
      value="${escHtml(formatClue(clue))}" inputmode="numeric" autocomplete="off" spellcheck="false">
  </label>`;
}

function renderClues() {
  $('rowClueGrid').innerHTML = state.rowClues.map((c, i) => clueItem('row', i, c)).join('');
  $('colClueGrid').innerHTML = state.colClues.map((c, i) => clueItem('col', i, c)).join('');
  refreshClueMarks();
}

/** 重新按当前线索算「不合法」标记（线索比需要的格子还长） */
function refreshClueMarks() {
  const rows = state.rowClues.length;
  const cols = state.colClues.length;
  const boxes = document.querySelectorAll('#rowClueGrid .sc-clue, #colClueGrid .sc-clue');
  boxes.forEach((label) => {
    const input = label.querySelector('input');
    const type = input.dataset.type;
    const index = Number(input.dataset.index);
    const parsed = parseClue(input.value);
    let bad = parsed === null;
    if (!bad) {
      const limit = type === 'row' ? cols : rows;
      bad = spanLength(parsed) > limit;
    }
    label.classList.toggle('is-bad', bad);
  });
}

function onClueInput(event) {
  const input = event.target;
  if (!input.matches('.sc-clue input')) return;
  const type = input.dataset.type;
  const index = Number(input.dataset.index);
  const parsed = parseClue(input.value);
  const list = type === 'row' ? state.rowClues : state.colClues;
  if (parsed === null) {
    // 留着让用户改完；先不写回，避免把半截输入当线索
    refreshClueMarks();
    return;
  }
  list[index] = parsed;
  state.solveInfo = null;
  state.suspects = [];
  $('btnDiagnose').hidden = true;
  $('diagBox').hidden = true;
  refreshClueMarks();
}

/* ============================ 求解 ============================ */

function solve() {
  const rows = state.rowClues.length;
  const cols = state.colClues.length;
  if (rows < 2 || cols < 2) {
    setStatus('至少要有 2 行 2 列', true);
    return;
  }

  // 输入框里还有非法内容时先拦住
  const bad = [...document.querySelectorAll('.sc-clue')].filter((el) => el.classList.contains('is-bad'));
  if (bad.length) {
    setStatus(`有 ${bad.length} 条线索写得不合法（红框），先改一下`, true);
    $('cardAnswer').hidden = true;
    return;
  }

  const t0 = performance.now();
  const res = solvePuzzle(state.rowClues, state.colClues, { deadlineMs: 2500 });
  const ms = performance.now() - t0;
  state.solveInfo = res;
  state.suspects = [];
  $('btnDiagnose').hidden = true;
  $('diagBox').hidden = true;

  if (res.status === 'invalid') {
    setStatus(res.reason || '线索放不下', true);
    $('cardAnswer').hidden = true;
    return;
  }

  // 线索太弱：所有线的合法排布都海量，搜索等于大海捞针，直接说清楚
  if (res.status === 'weak') {
    setStatus((res.reason || '线索太弱，靠搜索解不现实') + '。多半是线索少读了，先核对原图', true);
    $('cardAnswer').hidden = true;
    return;
  }

  if (res.status === 'contradiction') {
    setStatus(`无解：行列线索互相矛盾（${ms.toFixed(0)}ms）。点「定位错线索」可以找出是哪几条读错了`, true);
    $('cardAnswer').hidden = true;
    $('btnDiagnose').hidden = false;
    renderClues();
    return;
  }

  if (res.status === 'timeout') {
    if (res.grid) {
      setStatus('搜索超时：题目可能多解、约束太弱，下面是已推出的部分', true);
      showAnswer(res.grid, res, ms);
    } else {
      setStatus(`搜索 ${(ms / 1000).toFixed(1)} 秒仍推不出任何一格：线索约束太弱或题有多解。请核对线索，或换更清晰的整图截图`, true);
      $('cardAnswer').hidden = true;
    }
    return;
  }

  if (res.status === 'multi') {
    setStatus(`多解：线索不足以定死唯一答案，下面是其中一种（${res.solutions}+ 解，${ms.toFixed(0)}ms）`);
  } else {
    const via = res.logicOnly ? '纯逻辑推出' : '需要试探';
    setStatus(`唯一解 · ${via} · ${ms.toFixed(1)}ms`, false, true);
  }
  showAnswer(res.grid, res, ms);
}

function setStatus(text, isError, isOk) {
  const el = $('solveStatus');
  el.textContent = text;
  el.classList.toggle('is-error', !!isError);
  el.classList.toggle('is-ok', !!isOk && !isError);
}

function showAnswer(grid, res, ms) {
  const rows = state.rowClues.length;
  const cols = state.colClues.length;
  let filled = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === BLACK) filled++;

  $('answerHint').textContent = `${rows}×${cols} · 实心 ${filled} 格${res.logicOnly ? ' · 纯逻辑' : ''}`;
  $('cardAnswer').hidden = false;
  drawAnswer(grid);
}

/* ============================ 绘制答案 ============================ */

function drawAnswer(grid) {
  const rows = state.rowClues.length;
  const cols = state.colClues.length;
  const canvas = $('answer');
  const ctx = canvas.getContext('2d');

  const maxRowClue = state.rowClues.reduce((a, c) => Math.max(a, c.length), 0);
  const maxColClue = state.colClues.reduce((a, c) => Math.max(a, c.length), 0);

  const stage = canvas.parentElement;
  const availW = Math.max(240, (stage.clientWidth || 640) - 8);
  const availH = 640;

  // 格宽与线索区宽度互相牵制，迭代几次让它们自洽
  let cell = 30;
  for (let i = 0; i < 10; i++) {
    const clueW = 8 + maxRowClue * cell * 0.84;
    const clueH = 8 + maxColClue * cell * 0.84;
    const fitW = (availW - clueW - 12) / cols;
    const fitH = (availH - clueH - 12) / rows;
    const next = Math.max(8, Math.min(34, Math.floor(Math.min(fitW, fitH))));
    if (next === cell) break;
    cell = next;
  }

  const clueW = Math.max(cell * 0.84, 1) * maxRowClue + 10;
  const clueH = Math.max(cell * 0.84, 1) * maxColClue + 10;
  const gx = clueW + 4;
  const gy = clueH + 4;
  const W = gx + cols * cell + 6;
  const H = gy + rows * cell + 6;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  state.answerSize = { w: W, h: H };

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  const fontSize = Math.max(7, Math.min(cell * 0.64, cell * 0.84 * 0.86));
  ctx.font = `600 ${fontSize}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#334155';

  // 行线索：右对齐，最靠近网格的是最后一块
  for (let r = 0; r < rows; r++) {
    const clue = state.rowClues[r];
    ctx.textAlign = 'center';
    for (let k = 0; k < clue.length; k++) {
      const fromRight = clue.length - k;
      const x = gx - (fromRight - 0.5) * cell * 0.84 - 2;
      const y = gy + (r + 0.5) * cell;
      ctx.fillText(String(clue[k]), x, y);
    }
  }

  // 列线索：下对齐，最靠近网格的是最后一块
  for (let c = 0; c < cols; c++) {
    const clue = state.colClues[c];
    ctx.textAlign = 'center';
    for (let k = 0; k < clue.length; k++) {
      const fromBottom = clue.length - k;
      const y = gy - (fromBottom - 0.5) * cell * 0.84 - 2;
      const x = gx + (c + 0.5) * cell;
      ctx.fillText(String(clue[k]), x, y);
    }
  }

  // 底纹
  ctx.fillStyle = '#fbfcfe';
  ctx.fillRect(gx, gy, cols * cell, rows * cell);

  // 实心格：只留一点点缝，让相邻格连成一片图案
  const inset = Math.max(0, cell * 0.03);
  ctx.fillStyle = '#22304a';
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (grid[r * cols + c] !== BLACK) continue;
      ctx.fillRect(gx + c * cell + inset, gy + r * cell + inset, cell - inset * 2, cell - inset * 2);
    }
  }

  // 网格线：每 5 格加粗，外框最粗
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#c3cddb';
  ctx.beginPath();
  for (let c = 0; c <= cols; c++) {
    if (c % 5 === 0) continue;
    const x = Math.round(gx + c * cell) + 0.5;
    ctx.moveTo(x, gy);
    ctx.lineTo(x, gy + rows * cell);
  }
  for (let r = 0; r <= rows; r++) {
    if (r % 5 === 0) continue;
    const y = Math.round(gy + r * cell) + 0.5;
    ctx.moveTo(gx, y);
    ctx.lineTo(gx + cols * cell, y);
  }
  ctx.stroke();

  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#7d8ca6';
  ctx.beginPath();
  for (let c = 0; c <= cols; c += 5) {
    const x = Math.round(gx + c * cell) + 0.5;
    ctx.moveTo(x, gy);
    ctx.lineTo(x, gy + rows * cell);
  }
  for (let r = 0; r <= rows; r += 5) {
    const y = Math.round(gy + r * cell) + 0.5;
    ctx.moveTo(gx, y);
    ctx.lineTo(gx + cols * cell, y);
  }
  // 补最后一条边（格数不是 5 的倍数时）
  if (cols % 5) {
    const x = Math.round(gx + cols * cell) + 0.5;
    ctx.moveTo(x, gy);
    ctx.lineTo(x, gy + rows * cell);
  }
  if (rows % 5) {
    const y = Math.round(gy + rows * cell) + 0.5;
    ctx.moveTo(gx, y);
    ctx.lineTo(gx + cols * cell, y);
  }
  ctx.stroke();

  ctx.lineWidth = 2.2;
  ctx.strokeStyle = '#4b5a72';
  ctx.strokeRect(gx + 0.5, gy + 0.5, cols * cell, rows * cell);
}

/* ============================ 叠加校正图 ============================ */

/** 在原图上画网格与数字框，方便用户一眼看出有没有对齐 */
function drawOverlay() {
  const img = $('shot');
  const canvas = $('overlay');
  const a = state.analysis;
  if (!a || !img.naturalWidth) return;

  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.style.width = `${img.clientWidth}px`;
  canvas.style.height = `${img.clientHeight}px`;

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // 处理图坐标 → 原图坐标：裁剪识别时要再加回裁剪区的原点
  const k = a.scaleK || img.naturalWidth / a.width;
  const ox = a.originX || 0;
  const oy = a.originY || 0;
  const X = (x) => ox + x * k;
  const Y = (y) => oy + y * k;
  const g = a.grid;

  ctx.lineWidth = Math.max(1, 1.6 * k);
  ctx.strokeStyle = 'rgba(76, 92, 245, 0.82)';
  ctx.beginPath();
  for (let c = 0; c <= g.cols; c++) {
    const x = X(g.x0 + c * g.stepX);
    ctx.moveTo(x, Y(g.y0));
    ctx.lineTo(x, Y(g.y0 + g.rows * g.stepY));
  }
  for (let r = 0; r <= g.rows; r++) {
    const y = Y(g.y0 + r * g.stepY);
    ctx.moveTo(X(g.x0), y);
    ctx.lineTo(X(g.x0 + g.cols * g.stepX), y);
  }
  ctx.stroke();

  // 数字框
  ctx.lineWidth = Math.max(1, 1.2 * k);
  ctx.strokeStyle = 'rgba(15, 155, 168, 0.9)';
  const all = [];
  for (const boxes of a.rowBoxes) all.push(...boxes);
  for (const boxes of a.colBoxes) all.push(...boxes);
  for (const b of all) {
    ctx.strokeRect(X(b.x), Y(b.y), b.w * k, b.h * k);
  }
}

/* ============================ 定位错线索 ============================ */

function runDiagnose() {
  const info = state.solveInfo;
  if (!info || info.status !== 'contradiction') return;
  const t0 = performance.now();
  const suspects = diagnose(state.rowClues, state.colClues, { deadlineMs: 1200 });
  const ms = performance.now() - t0;

  if (!suspects.length) {
    $('diagBox').hidden = false;
    $('diagBox').textContent = `逐条排查后没有找到「去掉就能解」的线索（${ms.toFixed(0)}ms），可能是多条同时读错，请人工核对原图。`;
    setStatus('无解 · 未能定位到单条错线索', true);
    return;
  }

  state.suspects = suspects;
  const names = suspects
    .map((s) => {
      const arr = s.type === 'row' ? state.rowClues[s.index] : state.colClues[s.index];
      const fix = suggestClue(state.rowClues, state.colClues, s.type, s.index, { deadlineMs: 900 });
      const tail = fix ? `，可能是 ${formatClue(fix)}` : '';
      return `${s.type === 'row' ? '第 ' + (s.index + 1) + ' 行' : '第 ' + (s.index + 1) + ' 列'}（现为 ${formatClue(arr)}${tail}）`;
    })
    .join('；');

  $('diagBox').hidden = false;
  $('diagBox').textContent = `可疑线索：${names}。红框标的就是这些，改完再点求解（排查 ${ms.toFixed(0)}ms）。`;
  setStatus('无解 · 已定位可疑线索', true);
  renderClues();
}

/* ============================ 手动录入 / 示例 ============================ */

function buildManual() {
  const rows = Math.max(2, Math.min(MAX_GRID, Number($('manualRows').value) || 15));
  const cols = Math.max(2, Math.min(MAX_GRID, Number($('manualCols').value) || 15));
  $('manualRows').value = rows;
  $('manualCols').value = cols;

  state.analysis = null;
  state.lowKeys = new Set();
  state.suspects = [];
  state.solveInfo = null;
  state.rowClues = Array.from({ length: rows }, () => []);
  state.colClues = Array.from({ length: cols }, () => []);

  $('cardClues').hidden = false;
  $('cardAnswer').hidden = true;
  $('diagBox').hidden = true;
  $('clueHint').textContent = `${rows}×${cols}，逐行填线索，整行留空填 0`;
  $('clueHint').hidden = false;
  renderClues();
  setStatus('填好线索后点求解');
}

function loadSample() {
  const img = $('shot');
  img.removeAttribute('src');
  $('shotWrap').hidden = true;
  $('cropBar').hidden = true;
  clearSelector();
  cropRect = null;
  dragFrom = null;
  lastEv = null;
  $('dropEmpty').hidden = false;
  $('dropZone').classList.remove('is-filled');
  $('manualBox').hidden = true;

  state.analysis = null;
  state.lowKeys = new Set();
  state.suspects = [];
  state.rowClues = SAMPLE.rows.map((c) => c.slice());
  state.colClues = SAMPLE.cols.map((c) => c.slice());

  $('cardClues').hidden = false;
  $('clueHint').textContent = `示例题 15×15，已自动求解`;
  $('manualRows').value = 15;
  $('manualCols').value = 15;
  renderClues();
  solve();
}

function resetAll() {
  const img = $('shot');
  img.removeAttribute('src');
  $('shotWrap').hidden = true;
  $('cropBar').hidden = true;
  clearSelector();
  cropRect = null;
  dragFrom = null;
  lastEv = null;
  $('dropEmpty').hidden = false;
  $('dropZone').classList.remove('is-filled');
  $('manualBox').hidden = true;
  $('cardClues').hidden = true;
  $('cardAnswer').hidden = true;
  $('btnDiagnose').hidden = true;
  $('diagBox').hidden = true;
  $('clueHint').textContent = '识别结果可以直接改';

  state.analysis = null;
  state.rowClues = [];
  state.colClues = [];
  state.solveInfo = null;
  state.suspects = [];
  state.lowKeys = new Set();
  $('rowClueGrid').innerHTML = '';
  $('colClueGrid').innerHTML = '';
  setStatus('');
}

/* ============================ 导出 ============================ */

function savePng() {
  const canvas = $('answer');
  if (!state.solveInfo || !canvas.width) {
    toast($('toast'), '还没有解答可以保存', true);
    return;
  }
  canvas.toBlob((blob) => {
    if (!blob) {
      toast($('toast'), '导出失败', true);
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, `数织解答-${state.rowClues.length}x${state.colClues.length}-${stamp}.png`);
    toast($('toast'), '已保存解答图');
  }, 'image/png');
}

function copyClues() {
  if (!state.rowClues.length || !state.colClues.length) {
    toast($('toast'), '还没有线索可以复制', true);
    return;
  }
  const lines = [];
  lines.push(`# 数织 ${state.rowClues.length}×${state.colClues.length}`);
  lines.push('行:');
  for (const c of state.rowClues) lines.push('  ' + formatClue(c));
  lines.push('列:');
  for (const c of state.colClues) lines.push('  ' + formatClue(c));
  copyText(
    lines.join('\n'),
    () => toast($('toast'), '线索已复制'),
    () => toast($('toast'), '复制失败，请手动选择', true)
  );
}

/* ============================ 事件绑定 ============================ */

function openModal(id) {
  const el = $(id);
  if (el) el.hidden = false;
}

function closeModal(id) {
  const el = $(id);
  if (el) el.hidden = true;
}

function bind() {
  const drop = $('dropZone');
  const input = $('fileInput');

  // 空态点哪都能选图；已经有图时，点击是在框选或看图，别再弹文件选择框
  drop.addEventListener('click', () => {
    if (drop.classList.contains('is-filled')) return;
    input.click();
  });
  drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (file) onFile(file);
    input.value = '';
  });

  ['dragenter', 'dragover'].forEach((ev) => {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('is-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove('is-over');
    });
  });
  drop.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) onFile(file);
  });

  window.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file' && /^image\//.test(item.type)) {
        const file = item.getAsFile();
        if (file) {
          onFile(file);
          e.preventDefault();
        }
        return;
      }
    }
  });

  $('btnDemo').addEventListener('click', loadSample);

  bindSelector();
  $('btnWhole').addEventListener('click', () => {
    const img = $('shot');
    if (!img.naturalWidth) return;
    cropRect = null;
    $('selector').classList.add('is-idle');
    clearSelector();
    setCropTip('整图识别中');
    recognize(img, null);
  });
  $('btnRecrop').addEventListener('click', () => {
    if (!$('shot').naturalWidth) return;
    $('cardClues').hidden = true;
    $('cardAnswer').hidden = true;
    setStatus('');
    enterCropMode();
  });
  $('btnSwap').addEventListener('click', () => $('fileInput').click());
  $('btnManual').addEventListener('click', () => {
    const box = $('manualBox');
    box.hidden = !box.hidden;
    if (!box.hidden) {
      const rows = state.rowClues.length || 15;
      const cols = state.colClues.length || 15;
      $('manualRows').value = rows;
      $('manualCols').value = cols;
    }
  });
  $('btnClear').addEventListener('click', resetAll);
  $('btnManualBuild').addEventListener('click', buildManual);

  $('btnSolve').addEventListener('click', solve);
  $('btnDiagnose').addEventListener('click', runDiagnose);
  $('btnSavePng').addEventListener('click', savePng);
  $('btnCopyClues').addEventListener('click', copyClues);

  $('btnHelp').addEventListener('click', () => openModal('modalHelp'));
  document.addEventListener('click', (e) => {
    const id = e.target.dataset && e.target.dataset.close;
    if (id) closeModal(id);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal('modalHelp');
  });

  $('rowClueGrid').addEventListener('input', onClueInput);
  $('colClueGrid').addEventListener('input', onClueInput);
  $('rowClueGrid').addEventListener('keydown', onClueKey);
  $('colClueGrid').addEventListener('keydown', onClueKey);

  window.addEventListener('resize', () => {
    if ($('shot').naturalWidth && !$('shotWrap').hidden) {
      syncSelectorSize();
      drawSelector();
    }
    if (state.analysis) drawOverlay();
    if (state.solveInfo && state.solveInfo.grid && !$('cardAnswer').hidden) drawAnswer(state.solveInfo.grid);
  });
}

/** 上下键在同列的行/列线索之间跳，连续录入时省鼠标 */
function onClueKey(e) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const input = e.target;
  if (!input.matches('.sc-clue input')) return;
  const cells = [...document.querySelectorAll(`.sc-clue input[data-type="${input.dataset.type}"]`)];
  const i = cells.indexOf(input);
  const next = cells[i + (e.key === 'ArrowDown' ? 1 : -1)];
  if (next) {
    e.preventDefault();
    next.focus();
    next.select();
  }
}

/* ============================ 启动 ============================ */

function init() {
  bind();
  // 模板渲染要几百毫秒，放到空闲时段做，先让首屏可用
  const warm = () => buildTemplates();
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 1500 });
  else setTimeout(warm, 300);
}

init();
