/**
 * 手写体生成器
 *
 * 思路很朴素：手写之所以像手写，不在于字形本身，而在于「每个字都不一样」。
 * 所以这里不换字体、不做笔画变形，而是拿一款行书当骨架，逐字给一点旋转、大小、
 * 基线和字距的抖动，再把墨色压得不那么均匀，底下铺一层纸。
 *
 * 抖动全部由种子决定（mulberry32），同一份设置每次渲染结果完全一致——
 * 否则用户拖动一下滑块，整段字就换了个样，会觉得在闪。
 *
 * 字形走 opentype 的路径，而不是 ctx.fillText：路径能带着变换一起画，
 * 缩放时也不会被浏览器重排字距。
 */

import { $, escHtml, safeName, downloadBlob } from '../core/dom.js';
import { toast, createFontSource } from './page-kit.js';
import { findFont } from '../font/source.js';

const el = {
  text: $('hwText'),
  textState: $('textState'),
  textHint: $('textHint'),
  styleChips: $('styleChips'),
  rerollBtn: $('rerollBtn'),
  paperChips: $('paperChips'),
  sizeRange: $('sizeRange'), sizeVal: $('sizeVal'),
  lhRange: $('lhRange'), lhVal: $('lhVal'),
  indentChk: $('indentChk'),
  libSelect: $('libSelect'), srcState: $('srcState'), fontHint: $('fontHint'), retryBtn: $('retryBtn'),
  canvas: $('hwCanvas'),
  pngBtn: $('pngBtn'),
  stageHint: $('stageHint')
};

const W = 900;        // 画布逻辑宽度，导出的图是这个的两倍
const PAD = 64;
const MAX_CHARS = 300;
const EXPORT_SCALE = 2;

/** 三种笔迹风：数字都是「相对字号」的比例，换字号时浓淡与抖动幅度自动跟着变 */
const STYLES = {
  qingxiu: { rot: 1.0, scale: 0.03, dy: 0.018, gap: 0.016, alpha: [0.88, 1.0], weight: 0 },
  gongzheng: { rot: 0.35, scale: 0.008, dy: 0.006, gap: 0.006, alpha: [0.96, 1.0], weight: 0 },
  lacao: { rot: 3.2, scale: 0.08, dy: 0.05, gap: 0.055, alpha: [0.72, 0.95], weight: 0.016 }
};

const state = {
  font: null,
  label: '',
  text: '',
  style: 'qingxiu',
  paper: 'plain',
  size: 44,
  lh: 1.9,
  indent: true,
  seed: 20261206,
  missing: []
};

const pathCache = new Map();
let rafPending = false;

/* ---------- 随机 ---------- */

/** mulberry32：短、够均匀，种子相同序列就相同 */
function mulberry32(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- 排版参数 ---------- */

function currentStyle() {
  return STYLES[state.style] || STYLES.qingxiu;
}

/** 逐字算一次抖动值；序号参与种子，所以同一个字在不同位置长得也不一样 */
function buildItems() {
  const st = currentStyle();
  const fs = state.size;
  const font = state.font;
  const rnd = mulberry32(state.seed);
  const out = [];
  state.missing = [];

  for (const ch of state.text) {
    if (ch === '\n' || ch === '\r') {
      out.push({ nl: true });
      continue;
    }
    const r = () => rnd() * 2 - 1;   // -1 ~ 1
    const cp = ch.codePointAt(0);
    const gid = font ? font.charToGlyphIndex(ch) : 0;
    const miss = !font || !gid;
    if (miss && ch.trim()) state.missing.push(ch);
    let adv = fs;                       // 字库缺字时按全角走，挤在一起就难看了
    if (font && !miss) adv = font.getAdvanceWidth(ch, fs);
    if (ch === ' ') adv = fs * 0.32;
    else adv += fs * 0.03;              // 行书字形自带外扩，留一点字距，别糊成一片
    out.push({
      ch,
      miss,
      adv: adv * (1 + r() * st.gap),
      rot: (r() * st.rot * Math.PI) / 180,
      sc: 1 + r() * st.scale,
      dy: r() * st.dy * fs,
      alpha: st.alpha[0] + rnd() * (st.alpha[1] - st.alpha[0])
    });
  }
  return out;
}

const NO_LINE_START = '，。、；：？！）」』】…·,.;:?!)';

/** 按宽度折行：汉字哪里都能断，只把标点挡在行首之外；段落首行留两个字的缩进 */
function wrapItems(items) {
  const maxW = W - PAD * 2;
  const indent = state.indent ? state.size * 2 : 0;
  const lines = [];
  let line = [];
  let w = 0;
  let first = true;                      // 当前行是不是段落的头一行
  const push = (isFirst) => { lines.push({ items: line, indent: isFirst ? indent : 0 }); };

  for (const it of items) {
    if (it.nl) { push(first); line = []; w = 0; first = true; continue; }
    if (w + it.adv > maxW && line.length) {
      const next = it.ch;
      if (NO_LINE_START.includes(next)) {
        line.push(it);              // 标点跟着上一行走，宁可略微出界
        w = maxW + 1;
        continue;
      }
      push(first);
      line = [];
      w = 0;
      first = false;
    }
    line.push(it);
    w += it.adv;
  }
  push(first);
  return lines;
}

/* ---------- 画 ---------- */

function tracePath(ctx, path) {
  for (const c of path.commands) {
    if (c.type === 'M') ctx.moveTo(c.x, c.y);
    else if (c.type === 'L') ctx.lineTo(c.x, c.y);
    else if (c.type === 'Q') ctx.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
    else if (c.type === 'C') ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.type === 'Z') ctx.closePath();
  }
}

function glyphPath(ch, fs) {
  const key = `${fs}|${ch}`;
  let p = pathCache.get(key);
  if (!p) {
    p = state.font.getPath(ch, 0, 0, fs);
    if (pathCache.size > 900) pathCache.clear();
    pathCache.set(key, p);
  }
  return p;
}

function drawChar(ctx, it, x, base, fs) {
  const st = currentStyle();
  const cx = x + it.adv / 2;
  const cy = base - fs * 0.36;

  ctx.save();
  ctx.translate(cx, cy + it.dy);
  ctx.rotate(it.rot);

  if (it.miss) {
    // 字库里没有这个字：退回系统楷体，别让整段话断掉
    ctx.scale(it.sc, it.sc);
    ctx.font = `${fs}px "KaiTi", "STKaiti", "PingFang SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = `rgba(32,36,48,${it.alpha})`;
    ctx.fillText(it.ch, 0, 0);
    ctx.restore();
    return;
  }

  // font.getPath 出来的坐标已经是屏幕向下的（opentype 自己翻过 y），这里不能再翻
  ctx.scale(it.sc, it.sc);
  ctx.translate(-it.adv / 2, fs * 0.36);

  const path = glyphPath(it.ch, fs);
  ctx.beginPath();
  tracePath(ctx, path);
  ctx.fillStyle = `rgba(32,36,48,${it.alpha})`;
  ctx.fill('nonzero');
  if (st.weight) {
    // 潦草风描一道同色细边，笔画看起来更粗、更毛
    ctx.lineWidth = fs * st.weight;
    ctx.strokeStyle = `rgba(32,36,48,${it.alpha})`;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.restore();
}

const PAPERS = {
  plain: { bg: '#fdfbf6', line: '#cfd8e3' },
  warm: { bg: '#f6eedd', line: '#d8c9ad' },
  ruled: { bg: '#fdfbf6', line: '#c8d6e5' },
  grid: { bg: '#fffdf8', line: '#d5dde6' },
  note: { bg: '#fdf6c9', line: '#e8d88a' }
};

function drawPaper(ctx, w, h, fs, lh) {
  const p = PAPERS[state.paper] || PAPERS.plain;
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, w, h);

  const lineGap = lh * fs;
  const top = PAD;
  const baseOff = lineGap / 2 + fs * 0.36;   // 第一行基线相对行顶的偏移

  if (state.paper === 'ruled') {
    // 横线落在每行字的基线上，字才是「写在线里」而不是飘在线上
    ctx.strokeStyle = p.line;
    ctx.lineWidth = 1;
    for (let y = top + baseOff; y < h - 10; y += lineGap) {
      ctx.beginPath();
      ctx.moveTo(PAD * 0.5, y);
      ctx.lineTo(w - PAD * 0.5, y);
      ctx.stroke();
    }
    // 左边一条竖红杠
    ctx.strokeStyle = 'rgba(200,120,120,.45)';
    ctx.beginPath();
    ctx.moveTo(PAD * 0.72, 0);
    ctx.lineTo(PAD * 0.72, h);
    ctx.stroke();
  } else if (state.paper === 'note') {
    ctx.strokeStyle = 'rgba(196,90,80,.5)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, PAD * 0.55);
    ctx.lineTo(w, PAD * 0.55);
    ctx.stroke();
  }

  // 纸纹：三千个半透明小点，纯色底不至于像色块
  const rnd = mulberry32(state.seed ^ 0x9e3779b9);
  for (let i = 0; i < 3200; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    ctx.fillStyle = `rgba(90,80,64,${0.012 + rnd() * 0.03})`;
    ctx.fillRect(x, y, 1 + rnd() * 1.2, 1 + rnd() * 1.2);
  }
}

/**
 * 方格纸：不给整页画棋盘，而是按每个字的实际占位画格子——
 * 字距有抖动，棋盘格对不上，反而显得歪。
 */
function drawCharCells(ctx, lines, fs, lh) {
  ctx.strokeStyle = 'rgba(130,150,180,.35)';
  ctx.lineWidth = 1;
  lines.forEach((line, li) => {
    const top = PAD + li * lh * fs;
    const base = top + (lh * fs) / 2 + fs * 0.36;
    let x = PAD + line.indent;
    for (const it of line.items) {
      ctx.strokeRect(x, base - fs * 0.88, it.adv, fs * 1.04);
      x += it.adv;
    }
  });
}

function render(scale = 1, target = el.canvas) {
  const fs = state.size;
  const lh = state.lh;
  const items = buildItems();
  const lines = wrapItems(items);
  const h = Math.max(PAD * 2 + lines.length * lh * fs, PAD * 2 + lh * fs);

  target.width = Math.round(W * scale);
  target.height = Math.round(h * scale);
  const ctx = target.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  drawPaper(ctx, W, h, fs, lh);
  if (state.paper === 'grid') drawCharCells(ctx, lines, fs, lh);

  lines.forEach((line, li) => {
    const top = PAD + li * lh * fs;
    const base = top + (lh * fs) / 2 + fs * 0.36;
    let x = PAD + line.indent;
    for (const it of line.items) {
      drawChar(ctx, it, x, base, fs);
      x += it.adv;
    }
  });

  return { h, chars: state.text.replace(/\s/g, '').length };
}

function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    try {
      const { h } = render(1);
      el.stageHint.textContent = `${W} × ${Math.round(h)} px · 导出 ${W * EXPORT_SCALE} px 宽`;
      updateTextState();
    } catch (e) {
      toast(e.message, true);
    }
  });
}

/* ---------- 文案 ---------- */

function updateTextState() {
  const total = [...state.text].filter((c) => c !== '\n' && c !== '\r').length;
  el.textHint.textContent = `${total} / ${MAX_CHARS} 字`;
  if (!state.font) {
    el.textState.className = 'src-state';
    el.textState.textContent = '字库还在路上，先用系统楷体顶着，到了会自动换成手写体';
    return;
  }
  const miss = [...new Set(state.missing)];
  if (miss.length) {
    el.textState.className = 'src-state is-error';
    el.textState.textContent = `这套字库缺 ${miss.length} 个字（${miss.slice(0, 8).join(' ')}${miss.length > 8 ? '…' : ''}），已用系统楷体顶上，换一款字库或换句话更整齐`;
  } else {
    el.textState.className = 'src-state is-done';
    el.textState.textContent = `${total} 个字都在这套字库里`;
  }
}

function readText() {
  let v = el.text.value.replace(/\r/g, '');
  if ([...v].length > MAX_CHARS) {
    v = [...v].slice(0, MAX_CHARS).join('');
    el.text.value = v;
    toast(`最多 ${MAX_CHARS} 字，多的截掉了`);
  }
  state.text = v;
  scheduleRender();
}

/* ---------- 字库 ---------- */

const HAN_CATS = ['xingcao', 'kaishu'];

const fontSrc = createFontSource({
  srcState: el.srcState,
  select: el.libSelect,
  lastKeys: ['handwrite:last-font'],
  filter: (f) => HAN_CATS.includes(f.cat),
  onLibrary: (data, n, setSrc) => {
    el.fontHint.textContent = `${n} 款行草 / 楷书可当底子`;
    if (!n) setSrc('is-error', '字库里没有可用的行书字体');
  },
  onLibraryFail: (err, setSrc) => setSrc('is-error', `字体清单加载失败：${escHtml(err.message)}`),
  pickDefault: (data) => data.fonts.find((f) => f.name === '李旭科书法')
    || data.fonts.find((f) => f.cat === 'xingcao')
    || data.fonts[0],
  onFont: (entry) => {
    state.font = entry.font;
    state.label = entry.label;
    pathCache.clear();
    el.srcState.className = 'src-state is-done';
    el.srcState.textContent = `${entry.label} · ${entry.sub}`;
    scheduleRender();
  }
});

/* ---------- 事件 ---------- */

fontSrc.loadLibraryList();

// 行书字库动辄几 MB，慢网下会超时；失败时给一个重试入口，别让人对着系统楷体发呆
new MutationObserver(() => {
  el.retryBtn.hidden = !el.srcState.classList.contains('is-error');
}).observe(el.srcState, { attributes: true, attributeFilter: ['class'] });

el.retryBtn.addEventListener('click', () => {
  const entry = findFont(fontSrc.libData || { fonts: [] }, el.libSelect.value);
  if (!entry) { toast('先在下拉里选一款字库', true); return; }
  el.retryBtn.hidden = true;
  fontSrc.loadBuiltin(entry);
});

el.text.addEventListener('input', readText);

el.styleChips.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip || chip.id === 'rerollBtn') return;
  el.styleChips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('is-active', c === chip));
  state.style = chip.dataset.style;
  scheduleRender();
});

el.rerollBtn.addEventListener('click', () => {
  state.seed = (Math.random() * 1e9) | 0;
  scheduleRender();
  toast('换了一种笔迹');
});

el.paperChips.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  el.paperChips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('is-active', c === chip));
  state.paper = chip.dataset.paper;
  scheduleRender();
});

el.sizeRange.addEventListener('input', () => {
  state.size = Number(el.sizeRange.value);
  el.sizeVal.textContent = `${state.size} px`;
  scheduleRender();
});

el.lhRange.addEventListener('input', () => {
  state.lh = Number(el.lhRange.value);
  el.lhVal.textContent = `${state.lh.toFixed(2)} 倍`;
  scheduleRender();
});

el.indentChk.addEventListener('change', () => {
  state.indent = el.indentChk.checked;
  scheduleRender();
});

el.pngBtn.addEventListener('click', () => {
  if (!state.font) { toast('字库还没加载完', true); return; }
  const off = document.createElement('canvas');
  try {
    render(EXPORT_SCALE, off);
    off.toBlob((blob) => {
      if (!blob) { toast('导出失败，换浏览器试试', true); return; }
      const head = state.text.replace(/\s+/g, '').slice(0, 8) || '手写';
      downloadBlob(blob, `手写-${safeName(head, '手写')}-${off.width}x${off.height}.png`);
      toast(`已导出 ${off.width}×${off.height} PNG`);
    }, 'image/png');
  } catch (e) {
    toast(e.message, true);
  }
});

/* ---------- 起步 ---------- */

state.text = el.text.value;
readText();
