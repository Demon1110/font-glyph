/**
 * 手写体生成器
 *
 * 思路很朴素：手写之所以像手写，不在于字形本身，而在于「每个字都不一样」。
 * 所以这里不换字体、不做笔画变形，而是拿一款手写感的字体当骨架，逐字给一点旋转、大小、
 * 基线和字距的抖动，再把墨色压得不那么均匀，底下铺一张纸。
 *
 * 抖动全部由种子决定（mulberry32），同一份设置每次渲染结果完全一致——
 * 否则用户拖动一下滑块，整段字就换了个样，会觉得在闪。
 *
 * 抖多少不是写死的：倾斜、大小起伏、基线、字距、墨色、加粗六项都从 state.params 走，
 * 三组预设只是这六项的固定取值，滑块一动就转成自定义。
 *
 * 尺寸单位：版面坐标一律用「磅」（1/72 英寸），纸张和页边距按毫米录入，
 * 导出时再按 ppi 换算成像素。这样同一份排版在 150 / 300 / 600 ppi 下版式完全一样，
 * 只是清晰度不同——如果直接拿像素当单位，改 ppi 就得连字号一起改，没法用。
 *
 * 字形走 ctx.fillText，底子是系统自带的中文字体（楷体、行楷、仿宋……），
 * 不下载任何字库文件：打开就能写，断网也能写，代价是没法用行书精品字库。
 */

import { $, escHtml, safeName, downloadBlob } from '../core/dom.js';
import { toast, createFontSource } from './page-kit.js';
import { findFont } from '../font/source.js';

const MM = 72 / 25.4;        // 1 毫米 = 2.8346 磅
const MAX_CHARS = 300;

const el = {
  text: $('hwText'),
  textState: $('textState'),
  textHint: $('textHint'),
  styleChips: $('styleChips'),
  styleNow: $('styleNow'),
  rerollBtn: $('rerollBtn'),
  sizeChips: $('sizeChips'), customSize: $('customSize'),
  customW: $('customW'), customH: $('customH'),
  ppiChips: $('ppiChips'),
  sizeRange: $('sizeRange'), sizeVal: $('sizeVal'),
  lhRange: $('lhRange'), lhVal: $('lhVal'),
  trackRange: $('trackRange'), trackVal: $('trackVal'),
  padRange: $('padRange'), padVal: $('padVal'),
  paraRange: $('paraRange'), paraVal: $('paraVal'),
  alignChips: $('alignChips'),
  indentChk: $('indentChk'),
  pageHint: $('pageHint'),
  libSelect: $('libSelect'), srcState: $('srcState'), fontHint: $('fontHint'), retryBtn: $('retryBtn'),
  paperChips: $('paperChips'),
  inkChips: $('inkChips'),
  inkPick: $('inkPick'), inkPickDot: $('inkPickDot'), inkPickLabel: $('inkPickLabel'),
  inkColor: $('inkColor'),
  canvas: $('hwCanvas'),
  pngBtn: $('pngBtn'), fitWarn: $('fitWarn'),
  stageHint: $('stageHint'),
  load: $('hwLoad'), loadText: $('hwLoadText')
};

/* ---------- 底子字体 ---------- */

/**
 * 底子只用系统自带的中文字体：零字节、零请求、断网也能写。
 * stack 按「先新后旧」排，撞上哪台机器装的就用哪台；probe 用来判断本机到底有没有这一款。
 * 宋体标了 always：它是各家浏览器的中文兜底字体，基本等同于「一定有」。
 */
const FACES = [
  {
    key: 'kai',
    name: '楷体',
    desc: '最像手写，笔画带起收',
    stack: '"KaiTi", "STKaiti", "Kaiti SC", "楷体", serif',
    probe: ['KaiTi', 'STKaiti', 'Kaiti SC']
  },
  {
    key: 'xingkai',
    name: '华文行楷',
    desc: '连笔多，适合写长句',
    stack: '"STXingkai", "华文行楷", "Xingkai SC", "KaiTi", serif',
    probe: ['STXingkai', '华文行楷', 'Xingkai SC']
  },
  {
    key: 'fangsong',
    name: '仿宋',
    desc: '瘦长清劲，像钢笔稿',
    stack: '"FangSong", "STFangsong", "仿宋", serif',
    probe: ['FangSong', 'STFangsong']
  },
  {
    key: 'song',
    name: '宋体',
    desc: '横平竖直，偏印刷味',
    stack: '"SimSun", "Songti SC", "宋体", serif',
    probe: ['SimSun', 'Songti SC'],
    always: true
  },
  {
    key: 'hei',
    name: '黑体',
    desc: '笔画均匀，最不像手写',
    stack: '"SimHei", "Heiti SC", "黑体", sans-serif',
    probe: ['SimHei', 'Heiti SC']
  }
];

/**
 * 判断本机装没装某款字体：同一个「永」画两遍，一遍带上候选字体、一遍只用等宽兜底，
 * 像素完全一样就说明这款字被忽略了。CJK 字宽都是 1em，靠量宽度区分不出来，只能比像素。
 */
function hasFont(names) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const shot = (family) => {
    ctx.clearRect(0, 0, 64, 64);
    ctx.font = `48px ${family}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000';
    ctx.fillText('永', 32, 32);
    return ctx.getImageData(0, 0, 64, 64).data.join();
  };
  return names.some((n) => shot(`"${n}", monospace`) !== shot('monospace'));
}

/** 本机真正能用的那几款，至少保留楷体 */
const USABLE = (() => {
  const list = FACES.filter((f) => f.always || hasFont(f.probe));
  return list.length ? list : [FACES[0]];
})();

/** 默认底子：行楷最像手写，没有就退回楷体 */
const DEFAULT_FACE = USABLE.find((f) => f.key === 'xingkai') || USABLE[0];

/** 在线字库缺字时拿它顶上：楷体最接近行书的笔锋 */
const FALLBACK_FACE = USABLE.find((f) => f.key === 'kai') || DEFAULT_FACE;

/** 量一次字宽，系统字体没有 opentype 那套 advance 接口 */
const measureCtx = document.createElement('canvas').getContext('2d');
function advOf(ch, fs, stack) {
  measureCtx.font = `${fs}px ${stack}`;
  return measureCtx.measureText(ch).width || fs;
}

/** 纸张：给毫米尺寸，高为 0 表示随内容长（长图） */
const SIZES = {
  long: { label: '长图', w: 210, h: 0 },
  note: { label: '便签', w: 90, h: 90 },
  a5: { label: 'A5', w: 148, h: 210 },
  a4: { label: 'A4', w: 210, h: 297 },
  a4l: { label: 'A4 横', w: 297, h: 210 },
  custom: { label: '自定义', w: 0, h: 0 }
};

/**
 * 三组预设，数值就是「笔迹参数」那六个滑块的取值，单位跟界面上一致：
 * 倾斜用度，大小 / 基线 / 字距 / 加粗按字号百分比，墨色是最淡那个字的透明度。
 */
const STYLES = {
  qingxiu: { rot: 1.0, scale: 3.0, dy: 1.8, gap: 1.6, alpha: 88, weight: 0 },
  gongzheng: { rot: 0.4, scale: 1.0, dy: 0.6, gap: 0.6, alpha: 96, weight: 0 },
  lacao: { rot: 3.2, scale: 8.0, dy: 5.0, gap: 5.5, alpha: 72, weight: 1.6 }
};

/** 六个可调项：滑块范围、单位、小数位都在这里，界面和渲染读同一份定义 */
const PARAMS = [
  { key: 'rot', label: '倾斜', unit: '°', min: 0, max: 6, step: 0.1, dec: 1 },
  { key: 'scale', label: '大小起伏', unit: '%', min: 0, max: 15, step: 0.5, dec: 1 },
  { key: 'dy', label: '基线抖动', unit: '%', min: 0, max: 8, step: 0.1, dec: 1 },
  { key: 'gap', label: '字距松紧', unit: '%', min: 0, max: 10, step: 0.1, dec: 1 },
  { key: 'alpha', label: '墨色最淡', unit: '%', min: 40, max: 100, step: 1, dec: 0 },
  { key: 'weight', label: '笔画加粗', unit: '%', min: 0, max: 3, step: 0.1, dec: 1 }
];

/** 墨色：只换 RGB，透明度仍由「墨色最淡」逐字控制 */
const INKS = {
  hei: { label: '墨黑', rgb: '32,36,48', dot: '#202430' },
  lanhei: { label: '蓝黑', rgb: '26,46,84', dot: '#1a2e54' },
  brown: { label: '褐墨', rgb: '74,50,36', dot: '#4a3224' },
  pencil: { label: '铅笔', rgb: '94,98,106', dot: '#5e626a' }
};

/** 取色器没选过时的兜底墨色，与预设「墨黑」一致 */
const CUSTOM_INK = '#202430';

/** '#1a2e54' → '26,46,84'；容错处理手输的 #abc / 带空格的色号 */
function hexToRgb(hex) {
  let s = String(hex || '').trim().replace(/^#/, '');
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  const n = parseInt(s, 16);
  if (s.length !== 6 || Number.isNaN(n)) return '32,36,48';
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}

/** 当前墨色，预设和自定义走同一个出口 */
function inkOf() {
  if (state.ink === 'custom') {
    return { label: '自定义', rgb: hexToRgb(state.inkCustom), dot: state.inkCustom };
  }
  return INKS[state.ink] || INKS.hei;
}

/** 纸纹：只影响底子，不影响版心 */
const TEXTURES = {
  plain: { bg: '#fdfbf6', line: '#cfd8e3' },
  warm: { bg: '#f6eedd', line: '#d8c9ad' },
  ruled: { bg: '#fdfbf6', line: '#c8d6e5' },
  grid: { bg: '#fffdf8', line: '#d5dde6' },
  note: { bg: '#fdf6c9', line: '#e8d88a' }
};

const state = {
  font: null,                           // 在线字库解析出来的 opentype 字体；null 表示用系统字体
  face: DEFAULT_FACE,                   // 系统字体兜底，在线字库没选或没下载完时用它
  text: '',
  style: 'qingxiu',                     // 当前选中的预设；动过滑块就是 'custom'
  params: { ...STYLES.qingxiu },
  texture: 'plain',
  ink: 'hei',
  inkCustom: CUSTOM_INK,                // 自定义墨色，'hei' 之外的第五种选择
  paperSize: 'long',
  customW: 120,
  customH: 170,
  ppi: 300,
  size: 30,                             // 字号，磅
  lh: 1.9,
  track: 3,                             // 字距，按字号的百分比
  pad: 15,                              // 页边距，毫米
  paraGap: 0.4,                         // 段间距，按字高（字）
  align: 'left',
  indent: true,
  seed: 20261206
};

const pathCache = new Map();
let rafPending = false;
let rendering = false;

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

/* ---------- 排版 ---------- */

/** 当前纸张的版心尺寸（磅）；h 为 0 表示高度随内容 */
function sizeOf() {
  if (state.paperSize === 'custom') {
    return { w: state.customW * MM, h: state.customH * MM, auto: false };
  }
  const s = SIZES[state.paperSize] || SIZES.long;
  return { w: s.w * MM, h: s.h * MM, auto: s.h === 0 };
}

/** 逐字算一次抖动值；序号参与种子，所以同一个字在不同位置长得也不一样 */
function buildItems() {
  const p = state.params;
  const fs = state.size;
  const font = state.font;             // 在线字库解析出来的 opentype 字体，没选就是 null
  const rnd = mulberry32(state.seed);
  const rotRad = (p.rot * Math.PI) / 180;
  const scMax = p.scale / 100;
  const dyMax = (p.dy / 100) * fs;
  const gapMax = p.gap / 100;
  const alphaMin = p.alpha / 100;
  const track = (state.track / 100) * fs;
  const out = [];
  state.missing = [];

  for (const ch of state.text) {
    if (ch === '\n' || ch === '\r') {
      out.push({ nl: true });
      continue;
    }
    const r = () => rnd() * 2 - 1;   // -1 ~ 1
    let adv;
    if (font) {
      // 在线字库：字形自带外扩，按 opentype 给的 advance 走
      const gid = font.charToGlyphIndex(ch);
      if (!gid && ch.trim()) state.missing.push(ch);
      adv = (gid ? font.getAdvanceWidth(ch, fs) : fs) + track;
      if (ch === ' ') adv = fs * 0.32;
    } else {
      // 系统字体：量出来的就是实际宽度，汉字 1em，标点窄、空格更窄
      adv = ch === ' ' ? fs * 0.32 : advOf(ch, fs, state.face.stack) + track;
    }
    out.push({
      ch,
      adv: adv * (1 + r() * gapMax),
      rot: r() * rotRad,
      sc: 1 + r() * scMax,
      dy: r() * dyMax,
      alpha: alphaMin + rnd() * (1 - alphaMin)
    });
  }
  return out;
}

const NO_LINE_START = '，。、；：？！）」』】…·,.;:?!)';

/**
 * 按宽度折行：汉字哪里都能断，只把标点挡在行首之外；段落首行留两个字的缩进。
 * last 标记这一行的行尾是不是段落末尾，段间距靠它算。
 */
function wrapItems(items, maxW, indent) {
  const lines = [];
  let line = [];
  let w = 0;
  let first = true;
  const flush = (last) => {
    lines.push({ items: line, indent: first ? indent : 0, last });
    line = [];
    w = 0;
  };

  for (const it of items) {
    if (it.nl) { flush(true); first = true; continue; }
    if (w + it.adv > maxW && line.length) {
      if (NO_LINE_START.includes(it.ch)) {
        line.push(it);              // 标点跟着上一行走，宁可略微出界
        w = maxW + 1;
        continue;
      }
      flush(false);
      first = false;
    }
    line.push(it);
    w += it.adv;
  }
  flush(true);
  return lines;
}

/**
 * 排一次版，返回版心、每行纵向位置和是否溢出。
 * 纸张固定时才可能溢出：长图的高度本来就是排完再定的。
 */
function compose() {
  const fs = state.size;
  const pad = state.pad * MM;
  const page = sizeOf();
  const maxW = Math.max(page.w - pad * 2, fs);
  const lineH = fs * state.lh;
  const paraGap = state.paraGap * fs;

  // 居中时不要首行缩进：缩进会把整行往右顶，倍儿像排错了
  const indent = state.indent && state.align !== 'center' ? fs * 2 : 0;
  const lines = wrapItems(buildItems(), maxW, indent);
  const tops = [];
  let y = pad;
  lines.forEach((line, i) => {
    tops.push(y);
    y += lineH;
    if (line.last && i < lines.length - 1) y += paraGap;
  });

  const pageH = page.auto ? Math.max(y + pad, pad * 2 + lineH) : page.h;
  return {
    fs, pad, lineH, maxW, lines, tops,
    pageW: page.w,
    pageH,
    auto: page.auto,
    overflow: !page.auto && y + pad > page.h + 1
  };
}

/** 一行的起笔位置：居中时按整行宽度（含缩进）居中 */
function lineX(L, line) {
  const width = line.items.reduce((s, it) => s + it.adv, 0) + line.indent;
  const shift = state.align === 'center' ? Math.max((L.maxW - width) / 2, 0) : 0;
  return L.pad + shift + line.indent;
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

/** 同一字号下同一个字的轮廓只取一次，拖滑块时不用反复解析字库 */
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

/**
 * 一个字：挪到自己的格子中心，转一点、缩一点，然后照基线画出去。
 * 用 textBaseline = 'alphabetic' 直接坐在基线上，换字体也不会上下串位。
 */
function drawChar(ctx, it, x, base, fs, ink) {
  const wMax = state.params.weight / 100;
  const cx = x + it.adv / 2;

  ctx.save();
  ctx.translate(cx, base + it.dy);
  ctx.rotate(it.rot);
  ctx.scale(it.sc, it.sc);
  ctx.fillStyle = `rgba(${ink.rgb},${it.alpha})`;

  if (!state.font) {
    // 系统字体：坐在基线上画文字，换字体不会上下串位
    ctx.font = `${fs}px ${state.face.stack}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(it.ch, 0, 0);
    if (wMax) {
      ctx.lineWidth = fs * wMax;
      ctx.strokeStyle = `rgba(${ink.rgb},${it.alpha})`;
      ctx.lineJoin = 'round';
      ctx.strokeText(it.ch, 0, 0);
    }
    ctx.restore();
    return;
  }

  // 在线字库：走轮廓路径，字库缺字时退回系统楷体顶上
  if (!state.font.charToGlyphIndex(it.ch)) {
    ctx.font = `${fs}px ${FALLBACK_FACE.stack}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(it.ch, 0, 0);
    ctx.restore();
    return;
  }

  // getPath 的坐标已经是屏幕向下的，别再翻 y；原点从字中心挪回基线起点
  ctx.translate(-it.adv / 2, 0);
  ctx.beginPath();
  tracePath(ctx, glyphPath(it.ch, fs));
  ctx.fill('nonzero');
  if (wMax) {
    // 描一道同色细边，笔画看起来更粗、更毛，有钢笔压下去的感觉
    ctx.lineWidth = fs * wMax;
    ctx.strokeStyle = `rgba(${ink.rgb},${it.alpha})`;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.restore();
}

function drawTexture(ctx, L) {
  const p = TEXTURES[state.texture] || TEXTURES.plain;
  const { pageW: w, pageH: h, fs, lineH, tops, pad } = L;
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, w, h);

  if (state.texture === 'ruled') {
    // 横线落在每行字的基线上，字才是「写在线里」而不是飘在线上
    ctx.strokeStyle = p.line;
    ctx.lineWidth = 1;
    tops.forEach((top) => {
      const y = top + lineH / 2 + fs * 0.36;
      ctx.beginPath();
      ctx.moveTo(pad * 0.35, y);
      ctx.lineTo(w - pad * 0.35, y);
      ctx.stroke();
    });
    // 左边一条竖红杠
    ctx.strokeStyle = 'rgba(200,120,120,.45)';
    ctx.beginPath();
    ctx.moveTo(pad * 0.6, 0);
    ctx.lineTo(pad * 0.6, h);
    ctx.stroke();
  } else if (state.texture === 'note') {
    ctx.strokeStyle = 'rgba(196,90,80,.5)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, pad * 0.55);
    ctx.lineTo(w, pad * 0.55);
    ctx.stroke();
  }

  // 纸纹：按面积撒点，纯色底不至于像色块
  const rnd = mulberry32(state.seed ^ 0x9e3779b9);
  const n = Math.min(Math.max(Math.round(w * h * 0.007), 900), 9000);
  for (let i = 0; i < n; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    ctx.fillStyle = `rgba(90,80,64,${0.012 + rnd() * 0.03})`;
    ctx.fillRect(x, y, 0.6 + rnd() * 0.8, 0.6 + rnd() * 0.8);
  }
}

/**
 * 方格纸：不给整页画棋盘，而是按每个字的实际占位画格子——
 * 字距有抖动，棋盘格对不上，反而显得歪。
 */
function drawCharCells(ctx, L) {
  ctx.strokeStyle = 'rgba(130,150,180,.35)';
  ctx.lineWidth = 0.9;
  L.lines.forEach((line, i) => {
    const base = L.tops[i] + L.lineH / 2 + L.fs * 0.36;
    let x = lineX(L, line);
    for (const it of line.items) {
      ctx.strokeRect(x, base - L.fs * 0.88, it.adv, L.fs * 1.04);
      x += it.adv;
    }
  });
}

function paint(L, scale, target) {
  target.width = Math.max(1, Math.round(L.pageW * scale));
  target.height = Math.max(1, Math.round(L.pageH * scale));
  const ctx = target.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  drawTexture(ctx, L);
  if (state.texture === 'grid') drawCharCells(ctx, L);

  const ink = inkOf();
  L.lines.forEach((line, i) => {
    const base = L.tops[i] + L.lineH / 2 + L.fs * 0.36;
    let x = lineX(L, line);
    for (const it of line.items) {
      drawChar(ctx, it, x, base, L.fs, ink);
      x += it.adv;
    }
  });
}

/** 预览按比例缩到 1400 px 以内画一张，CSS 再缩到容器宽 */
function previewScale(L) {
  return Math.min(2, 1400 / Math.max(L.pageW, L.pageH));
}

function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  rendering = true;
  syncLoading();
  requestAnimationFrame(() => {
    try {
      const L = compose();
      paint(L, previewScale(L), el.canvas);
      updateHints(L);
      updateTextState();
    } catch (e) {
      toast(e.message, true);
    }
    rafPending = false;
    // 再等一帧，保证这一帧真的画出去了，遮罩才收
    requestAnimationFrame(() => { rendering = false; syncLoading(); });
  });
}

/** 右上角尺寸提示、纸张摘要、溢出警告 */
function updateHints(L) {
  const w = Math.round((L.pageW * state.ppi) / 72);
  const h = Math.round((L.pageH * state.ppi) / 72);
  el.stageHint.textContent = `${w} × ${h} px · ${state.ppi} ppi`;
  const mmW = Math.round(L.pageW / MM);
  const mmH = Math.round(L.pageH / MM);
  el.pageHint.textContent = `${mmW} × ${mmH} mm`;
  el.fitWarn.hidden = !L.overflow;
}

/**
 * 遮罩的显隐看两件事：在线字库是不是还在下载 / 解析，以及这一轮排字有没有排完。
 * 遮罩自带 120ms 的显形延时，正常速度的拖动滑块根本不会闪。
 */
function syncLoading() {
  const src = (el.srcState.textContent || '').replace(/\s+/g, ' ').trim();
  let text = '';
  if (/^正在/.test(src)) text = src;
  else if (rendering) text = '正在排字…';
  if (!text) { el.load.classList.remove('is-on'); return; }
  el.loadText.textContent = text;
  el.load.classList.add('is-on');
}

/* ---------- 文案 ---------- */

function updateTextState() {
  const total = [...state.text].filter((c) => c !== '\n' && c !== '\r').length;
  el.textHint.textContent = `${total} / ${MAX_CHARS} 字`;

  if (!state.font) {
    el.textState.className = 'src-state is-done';
    el.textState.textContent = total
      ? `${total} 个字，用系统${state.face.name}写成手写体`
      : '写几个字试试，换行就是分段';
    return;
  }

  const miss = [...new Set(state.missing)];
  if (miss.length) {
    el.textState.className = 'src-state is-error';
    el.textState.textContent = `这套字库缺 ${miss.length} 个字（${miss.slice(0, 8).join(' ')}${miss.length > 8 ? '…' : ''}），已用系统字体顶上，换一款字库或换句话更整齐`;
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

/* ---------- 字库：系统自带 + 在线行草 ---------- */

const FACE_KEY = 'handwrite:last-face';   // 记住上次选的字体，系统字体存 'sys:xxx'，在线字库存路径
const HAN_CATS = ['xingcao', 'kaishu'];

const readLast = () => {
  try { return localStorage.getItem(FACE_KEY) || ''; } catch (e) { return ''; }
};

/** 把本机可用的系统字体插到下拉框最前面，放在在线字库上面 */
function addSystemGroup() {
  if (el.libSelect.querySelector('optgroup[data-sys]')) return;
  const group = document.createElement('optgroup');
  group.dataset.sys = '1';
  group.label = `系统自带（${USABLE.length}）`;
  USABLE.forEach((f) => {
    const o = document.createElement('option');
    o.value = `sys:${f.key}`;
    o.textContent = `${f.name} · ${f.desc}`;
    group.appendChild(o);
  });
  // 占位选项「从内置字体库选一款…」留在最上面，系统字体紧跟其后
  const anchor = el.libSelect.children[1] || null;
  el.libSelect.insertBefore(group, anchor);
  el.libSelect.hidden = false;
}

/** 切到系统字体：丢掉 opentype 字体和它的轮廓缓存 */
function applySystem(key, silent) {
  const face = USABLE.find((f) => f.key === key) || DEFAULT_FACE;
  state.face = face;
  state.font = null;
  pathCache.clear();
  el.libSelect.value = `sys:${face.key}`;
  el.srcState.className = 'src-state is-done';
  el.srcState.textContent = `系统${face.name} · 自带字体，无需下载`;
  try { localStorage.setItem(FACE_KEY, `sys:${face.key}`); } catch (e) { /* 隐私模式 */ }
  if (!silent) scheduleRender();
}

const fontSrc = createFontSource({
  srcState: el.srcState,
  select: el.libSelect,
  lastKeys: [FACE_KEY],
  filter: (f) => HAN_CATS.includes(f.cat),
  onLibrary: (data, n) => {
    addSystemGroup();
    el.fontHint.textContent = `系统字体 ${USABLE.length} 款 · 在线行草 ${n} 款`;
    // 上次选的是系统字体，就别顺手把两兆的行书拉下来
    if (readLast().startsWith('sys:')) applySystem(readLast().slice(4), true);
  },
  onLibraryFail: (err, setSrc) => {
    addSystemGroup();
    setSrc('is-error', `在线字库清单没取到（${escHtml(err.message)}），系统字体照常可用`);
  },
  pickDefault: (data) => (readLast().startsWith('sys:') ? null : (
    data.fonts.find((f) => f.name === '李旭科书法')
    || data.fonts.find((f) => f.cat === 'xingcao')
    || data.fonts[0]
  )),
  onFont: (entry) => {
    state.font = entry.font;
    pathCache.clear();
    // 副标题是「文件名 · 体积」，这里只留体积，省得把状态行撑成两行
    const sizeTxt = String(entry.sub || '').split(' · ').pop();
    el.srcState.className = 'src-state is-done';
    el.srcState.textContent = `${entry.label} · ${sizeTxt}`;
    scheduleRender();
  }
});

/* 下拉里选到 sys: 开头的交给系统字体，在线字库那条由 createFontSource 自己处理 */
el.libSelect.addEventListener('change', () => {
  const v = el.libSelect.value;
  if (v.startsWith('sys:')) applySystem(v.slice(4));
});

/* ---------- 笔迹参数 ---------- */

const STYLE_LABEL = { qingxiu: '清秀', gongzheng: '工整', lacao: '潦草', custom: '自定义' };

const pFields = PARAMS.map((d) => {
  const id = 'p' + d.key[0].toUpperCase() + d.key.slice(1);
  return { d, input: $(id), val: $(id + 'Val') };
});

function fmtParam(d, v) {
  return `${Number(v).toFixed(d.dec)}${d.unit}`;
}

function syncParamInputs() {
  for (const { d, input, val } of pFields) {
    input.value = state.params[d.key];
    val.textContent = fmtParam(d, state.params[d.key]);
  }
}

/** 选中哪一组：预设就把六个滑块拉过去，自定义就只亮标签 */
function markStyle(key) {
  state.style = key;
  el.styleChips.querySelectorAll('.chip[data-style]').forEach((c) => {
    c.classList.toggle('is-active', c.dataset.style === key);
    if (c.dataset.style === 'custom') c.hidden = key !== 'custom';
  });
  el.styleNow.textContent = STYLE_LABEL[key] || '';
}

function applyStyle(key) {
  const preset = STYLES[key];
  if (!preset) return;
  state.params = { ...preset };
  syncParamInputs();
  markStyle(key);
  scheduleRender();
}

pFields.forEach(({ d, input, val }) => {
  input.addEventListener('input', () => {
    const v = Number(input.value);
    state.params[d.key] = v;
    val.textContent = fmtParam(d, v);
    if (state.style !== 'custom') markStyle('custom');
    scheduleRender();
  });
});

/* ---------- 事件 ---------- */

fontSrc.loadLibraryList();

// 在线字库动辄几 MB，慢网下会超时；失败时给一个重试入口，别让人对着系统字体发呆
new MutationObserver(() => {
  el.retryBtn.hidden = !el.srcState.classList.contains('is-error');
  syncLoading();
}).observe(el.srcState, {
  attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true
});

el.retryBtn.addEventListener('click', () => {
  const entry = findFont(fontSrc.libData || { fonts: [] }, el.libSelect.value);
  if (!entry) { toast('先在下拉里选一款在线字库', true); return; }
  el.retryBtn.hidden = true;
  fontSrc.loadBuiltin(entry);
});

el.text.addEventListener('input', readText);

/** 一组胶囊按钮：点哪个哪个亮，再把值交出去 */
function bindChips(container, key, onPick) {
  container.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip || !chip.dataset[key]) return;
    container.querySelectorAll('.chip').forEach((c) => c.classList.toggle('is-active', c === chip));
    onPick(chip.dataset[key]);
    scheduleRender();
  });
}

el.styleChips.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  // 「换一次抖动」没有 data-style，走它自己的监听
  if (!chip || !chip.dataset.style) return;
  applyStyle(chip.dataset.style);
});

bindChips(el.sizeChips, 'size', (v) => {
  state.paperSize = v;
  el.customSize.hidden = v !== 'custom';
});
bindChips(el.ppiChips, 'ppi', (v) => { state.ppi = Number(v); });
bindChips(el.paperChips, 'paper', (v) => { state.texture = v; });
bindChips(el.inkChips, 'ink', (v) => { state.ink = v; });

// 自定义墨色：原生取色器铺在胶囊里，边拖边说结果，胶囊文字换成色号
el.inkColor.addEventListener('input', () => {
  state.inkCustom = el.inkColor.value;
  state.ink = 'custom';
  el.inkPickDot.style.background = state.inkCustom;
  el.inkPickLabel.textContent = state.inkCustom.toUpperCase();
  el.inkPick.title = `自定义墨色 ${state.inkCustom.toUpperCase()}，再点可换个色`;
  el.inkChips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('is-active', c === el.inkPick));
  scheduleRender();
});
bindChips(el.alignChips, 'align', (v) => {
  state.align = v;
  el.indentChk.disabled = v === 'center';
});

[el.customW, el.customH].forEach((input) => {
  input.addEventListener('input', () => {
    const v = Math.min(Math.max(Number(input.value) || 40, 40), 500);
    if (input === el.customW) state.customW = v;
    else state.customH = v;
    scheduleRender();
  });
  // 输入框里的数被夹到 40–500 之后，失焦或回车时把框里的数字改回真实值
  const sync = () => { input.value = input === el.customW ? state.customW : state.customH; };
  input.addEventListener('blur', sync);
  input.addEventListener('change', sync);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { sync(); input.blur(); } });
});

// 只重掷种子：六项参数不动，同一套设置换一种落笔方式
el.rerollBtn.addEventListener('click', () => {
  state.seed = (Math.random() * 1e9) | 0;
  scheduleRender();
  toast('换了一组落笔，参数没动');
});

/**
 * 排版五项：范围写在 HTML 的 input 上，这里的初值也从 DOM 读一次，
 * 免得改了页面上的默认值、JS 里还留着一个旧数，第一次渲染和滑杆对不上。
 */
const layoutFields = [
  { input: el.sizeRange, val: el.sizeVal, key: 'size', fmt: (v) => `${v} pt` },
  { input: el.lhRange, val: el.lhVal, key: 'lh', fmt: (v) => `${v.toFixed(2)} 倍` },
  { input: el.trackRange, val: el.trackVal, key: 'track', fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%` },
  { input: el.padRange, val: el.padVal, key: 'pad', fmt: (v) => `${v} mm` },
  { input: el.paraRange, val: el.paraVal, key: 'paraGap', fmt: (v) => `${v.toFixed(1)} 字` }
];

function syncLayout() {
  for (const f of layoutFields) {
    const v = Number(f.input.value);
    state[f.key] = v;
    f.val.textContent = f.fmt(v);
  }
}

layoutFields.forEach((f) => {
  f.input.addEventListener('input', syncLayout);
  f.input.addEventListener('input', scheduleRender);
});

el.indentChk.addEventListener('change', () => {
  state.indent = el.indentChk.checked;
  scheduleRender();
});

el.pngBtn.addEventListener('click', () => {
  if (!state.text.trim()) { toast('先写点什么', true); return; }
  // 在线字库还没下载完就导出，画出来会是空的，先拦住
  if (el.libSelect.value && !el.libSelect.value.startsWith('sys:') && !state.font) {
    toast('字库还在下载，稍等一下', true);
    return;
  }
  const off = document.createElement('canvas');
  const done = () => { rendering = false; syncLoading(); };
  rendering = true;
  syncLoading();
  try {
    const L = compose();
    paint(L, state.ppi / 72, off);
    off.toBlob((blob) => {
      done();
      if (!blob) { toast('导出失败，换浏览器试试', true); return; }
      const head = state.text.replace(/\s+/g, '').slice(0, 8) || '手写';
      downloadBlob(blob, `手写-${safeName(head, '手写')}-${off.width}x${off.height}.png`);
      toast(`已导出 ${off.width}×${off.height} PNG · ${state.ppi} ppi`);
    }, 'image/png');
  } catch (e) {
    done();
    toast(e.message, true);
  }
});

/* ---------- 起步 ---------- */

state.text = el.text.value;
state.indent = el.indentChk.checked;
syncLayout();
syncParamInputs();
readText();