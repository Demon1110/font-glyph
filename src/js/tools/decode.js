/**
 * 字体反混淆还原
 *
 * 网站做字体反爬时，通常把网页里的字符换成私有区码点（或生僻字），再用一张
 * 自定义字体把这些码点画成原来的样子。还原分两条路：
 *
 *   1. 字形名：大多数混淆字体只打乱 cmap，字形名（uniXXXX / AGL 标准名）还是真实字符，
 *      读 cmap → 字形名 → Unicode 即可得到字典。
 *   2. 轮廓识别：字形名也被改掉时，把每个字形画到 canvas，与候选字符用系统字体渲染的
 *      结果做归一化相关性比对，取最像的。
 *
 * 两条路都只在本机浏览器里完成。
 */

import { readUpload, toast, esc, fmtNum } from './font-source.js';
import { copyText, downloadBlob } from '../core/dom.js';

const $ = (id) => document.getElementById(id);

const el = {
  fileBtn: $('fileBtn'),
  fileInput: $('fileInput'),
  demoBtn: $('demoBtn'),
  srcState: $('srcState'),
  dropZone: $('dropZone'),
  input: $('input'),
  inputHint: $('inputHint'),
  optEscape: $('optEscape'),
  obfPreview: $('obfPreview'),
  output: $('output'),
  outHint: $('outHint'),
  unmappedBox: $('unmappedBox'),
  outActions: $('outActions'),
  copyBtn: $('copyBtn'),
  dlTxtBtn: $('dlTxtBtn'),
  dictHint: $('dictHint'),
  stTotal: $('stTotal'),
  stDone: $('stDone'),
  stMiss: $('stMiss'),
  stWarn: $('stWarn'),
  mode: $('mode'),
  optVerify: $('optVerify'),
  refFamily: $('refFamily'),
  extraCands: $('extraCands'),
  rerunBtn: $('rerunBtn'),
  adoptBtn: $('adoptBtn'),
  dictList: $('dictList'),
  dictActions: $('dictActions'),
  copyJsonBtn: $('copyJsonBtn'),
  dlJsonBtn: $('dlJsonBtn')
};

const state = {
  font: null,        // opentype 字体对象
  buffer: null,      // 解析用的字节
  raw: null,         // 原始文件字节，给预览用
  label: '',
  sub: '',
  entries: [],       // { cp, gid, name, code, nameChar, matchChar, score, char, method }
  map: new Map(),    // cp -> entry
  runId: 0,
  faceName: ''
};

/* ---------- 字形名 → 字符 ---------- */

const AGL = {};
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz') AGL[c] = c;
'zero one two three four five six seven eight nine'.split(' ').forEach((n, i) => { AGL[n] = String(i); });
Object.assign(AGL, {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&',
  quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-',
  period: '.', slash: '/', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?',
  at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_',
  grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~'
});

/** opentype.js 对没有名字的字形会给 glyph00012 这种占位名 */
function isPlaceholderName(name) {
  return !name || /^glyph\d+$/i.test(name) || /^\.notdef$/.test(name);
}

function glyphNameToChar(name) {
  if (isPlaceholderName(name)) return null;
  if (/^uni([0-9A-Fa-f]{4})+$/.test(name)) {
    return name.slice(3).match(/.{4}/g).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  }
  if (/^u[0-9A-Fa-f]{4,6}$/.test(name)) {
    const cp = parseInt(name.slice(1), 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : null;
  }
  const base = name.split('.')[0];
  if (AGL[base]) return AGL[base];
  return null;
}

/* ---------- 轮廓识别 ---------- */

const R = 80;      // 原始渲染尺寸
const OUT = 40;    // 归一化后的尺寸
let cvA, cvB, cvT, cxA, cxB, cxT;
function canvases() {
  if (!cvA) {
    cvA = document.createElement('canvas'); cvA.width = cvA.height = R;
    cvB = document.createElement('canvas'); cvB.width = cvB.height = R;
    cvT = document.createElement('canvas'); cvT.width = cvT.height = OUT;
    cxA = cvA.getContext('2d', { willReadFrequently: true });
    cxB = cvB.getContext('2d', { willReadFrequently: true });
    cxT = cvT.getContext('2d', { willReadFrequently: true });
  }
  return { a: cvA, b: cvB, cxA, cxB, cxT };
}

/** 找出有墨迹的包围盒 */
function inkBox(data) {
  let x0 = R, y0 = R, x1 = -1, y1 = -1;
  for (let y = 0; y < R; y++) {
    for (let x = 0; x < R; x++) {
      if (data[(y * R + x) * 4 + 3] > 40) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** 裁掉空白、等比缩进 OUT×OUT，再做去均值归一化，得到可以比 cosine 的向量 */
function vectorOf(canvas, ctx) {
  const box = inkBox(ctx.getImageData(0, 0, R, R).data);
  if (!box) return null;
  const w = box.x1 - box.x0 + 1;
  const h = box.y1 - box.y0 + 1;
  const s = OUT / Math.max(w, h);
  const dw = Math.max(1, w * s);
  const dh = Math.max(1, h * s);
  const { cxT: c2 } = canvases();
  c2.clearRect(0, 0, OUT, OUT);
  c2.drawImage(canvas, box.x0, box.y0, w, h, (OUT - dw) / 2, (OUT - dh) / 2, dw, dh);
  const d = c2.getImageData(0, 0, OUT, OUT).data;
  const v = new Float32Array(OUT * OUT);
  let mean = 0;
  for (let i = 0; i < v.length; i++) { v[i] = d[i * 4 + 3]; mean += v[i]; }
  mean /= v.length;
  let norm = 0;
  for (let i = 0; i < v.length; i++) { v[i] -= mean; norm += v[i] * v[i]; }
  norm = Math.sqrt(norm);
  if (!norm) return null;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

/** 把混淆字体里的字形按 opentype 轮廓画出来 */
function vectorOfGlyph(glyph, upm) {
  const { a, cxA } = canvases();
  cxA.setTransform(1, 0, 0, 1, 0, 0);
  cxA.clearRect(0, 0, R, R);
  const size = R * 0.9;
  const scale = size / upm;
  const adv = (glyph.advanceWidth || upm) * scale;
  const x = Math.max(0.5, (R - adv) / 2);
  const y = (R + size * 0.76) / 2;
  try {
    const p = glyph.getPath(x, y, size);
    p.fill = '#000';
    p.draw(cxA);
  } catch (e) {
    return null;
  }
  return vectorOf(a, cxA);
}

/** 候选字符用系统字体渲染 */
function vectorOfChar(ch, family) {
  const { b, cxB } = canvases();
  cxB.setTransform(1, 0, 0, 1, 0, 0);
  cxB.clearRect(0, 0, R, R);
  cxB.font = `${Math.round(R * 0.78)}px ${family}`;
  cxB.textBaseline = 'alphabetic';
  cxB.fillStyle = '#000';
  cxB.fillText(ch, R * 0.1, R * 0.8);
  return vectorOf(b, cxB);
}

const cosine = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/* ---------- 建字典 ---------- */

function setSrc(cls, html) {
  el.srcState.className = 'src-state' + (cls ? ` ${cls}` : '');
  el.srcState.innerHTML = html;
}

function applyFont(f) {
  state.font = f.font;
  state.buffer = f.buffer;
  state.label = f.label;
  state.sub = f.sub || '';
  const cmap = f.font.tables.cmap.glyphIndexMap || {};
  setSrc('is-done',
    `<span class="name">${esc(f.label)}</span>` +
    `<span>· ${esc(f.sub || '')}</span>` +
    `<span>· ${fmtNum(f.font.numGlyphs)} 字形 / ${fmtNum(Object.keys(cmap).length)} 码点</span>` +
    (f.note ? `<span>· ${esc(f.note)}</span>` : ''));
  installPreview();
  el.rerunBtn.disabled = false;
  buildDictionary();
}

/** 用原始文件注册 @font-face，让「原始字形」预览能画出网站上看起来的样子 */
function fontFormat(buf) {
  const t = new Uint8Array(buf, 0, 4);
  const tag = String.fromCharCode(t[0], t[1], t[2], t[3]);
  if (tag === 'wOFF') return 'woff';
  if (tag === 'wOF2') return 'woff2';
  if (tag === 'OTTO') return 'opentype';
  return 'truetype';
}

async function installPreview() {
  try {
    const old = document.getElementById('obf-face-style');
    if (old) { URL.revokeObjectURL(old.dataset.url || ''); old.remove(); }
    const name = `ObfPreview${Date.now()}`;
    const url = URL.createObjectURL(new Blob([state.raw]));
    const style = document.createElement('style');
    style.id = 'obf-face-style';
    style.dataset.url = url;
    style.textContent = `@font-face{font-family:"${name}";src:url(${url}) format("${fontFormat(state.raw)}");}`;
    document.head.appendChild(style);
    await document.fonts.load(`32px "${name}"`);
    state.faceName = name;
    el.obfPreview.style.fontFamily = `"${name}", "Microsoft YaHei", sans-serif`;
    decodeText();
  } catch (e) {
    console.warn('[decode] 预览字体注册失败', e);
    state.faceName = '';
    el.obfPreview.style.fontFamily = '';
  }
}

function candidateChars() {
  const set = new Set();
  for (const e of state.entries) if (e.nameChar) set.add(e.nameChar);
  for (const ch of el.extraCands.value) if (ch.trim()) set.add(ch);
  return [...set];
}

async function buildDictionary() {
  if (!state.font) return;
  const run = ++state.runId;
  const font = state.font;
  const upm = font.unitsPerEm || 1000;
  const cmap = font.tables.cmap.glyphIndexMap || {};
  const mode = el.mode.value;

  state.entries = Object.keys(cmap).map((k) => {
    const gid = cmap[k];
    const glyph = font.glyphs.get(gid);
    const name = glyph ? glyph.name : '';
    return {
      cp: Number(k), gid, glyph, name,
      code: 'U+' + Number(k).toString(16).toUpperCase().padStart(4, '0'),
      nameChar: glyphNameToChar(name),
      matchChar: null, score: null, char: null, method: ''
    };
  }).sort((a, b) => a.cp - b.cp);

  const needOutline = mode === 'outline' || mode === 'auto' || el.optVerify.checked;
  if (needOutline) {
    const family = el.refFamily.value.trim() || 'sans-serif';
    const cands = candidateChars();
    const refVecs = new Map();
    for (const c of cands) {
      const v = vectorOfChar(c, family);
      if (v) refVecs.set(c, v);
    }
    el.dictHint.textContent = `正在比对轮廓…`;
    for (let i = 0; i < state.entries.length; i++) {
      const e = state.entries[i];
      // 「校验字形名」只需要给有名字的字形算；auto/name 模式下没名字的才需要识别
      const wantMatch = mode === 'outline' || !e.nameChar || el.optVerify.checked;
      if (wantMatch && e.glyph && refVecs.size) {
        const v = vectorOfGlyph(e.glyph, upm);
        if (v) {
          let best = null, bestS = -1;
          for (const [c, rv] of refVecs) {
            const s = cosine(v, rv);
            if (s > bestS) { bestS = s; best = c; }
          }
          // 字形名对应字符的得分：与最佳候选只差一点（如 I / l 裁掉空白后几乎同形）就不算可疑；
          // 最佳候选自己也得足够像（≥ 0.85），否则只是没认出来，不能反过来怀疑字形名
          const rv = e.nameChar && refVecs.get(e.nameChar);
          const nameScore = rv ? cosine(v, rv) : -1;
          if (e.nameChar && (bestS - nameScore < 0.08 || bestS < 0.85)) { best = e.nameChar; bestS = Math.max(bestS, nameScore); }
          e.matchChar = best;
          e.score = bestS;
        }
      }
      if ((i & 15) === 15) {
        el.dictHint.textContent = `正在比对轮廓… ${i + 1} / ${state.entries.length}`;
        await new Promise((r) => requestAnimationFrame(r));
        if (run !== state.runId) return;
      }
    }
  }

  for (const e of state.entries) {
    const usable = e.matchChar && e.score >= 0.6;
    if (mode === 'outline') {
      e.char = usable ? e.matchChar : null;
      e.method = usable ? '轮廓' : '';
      continue;
    }
    if (e.nameChar) {
      e.char = e.nameChar;
      e.method = '字形名';
      if (e.matchChar && usable && e.matchChar !== e.nameChar) e.method = '字形名?';
    } else if (mode === 'auto' && usable) {
      e.char = e.matchChar;
      e.method = '轮廓';
    } else {
      e.char = null;
      e.method = '';
    }
  }

  state.map = new Map(state.entries.filter((e) => e.char).map((e) => [e.cp, e]));
  renderDictionary();
  decodeText();
}

function renderDictionary() {
  const es = state.entries;
  const done = es.filter((e) => e.char).length;
  const warn = es.filter((e) => e.method === '字形名?').length;
  el.stTotal.textContent = fmtNum(es.length);
  el.stDone.textContent = fmtNum(done);
  el.stMiss.textContent = fmtNum(es.length - done);
  el.stWarn.textContent = fmtNum(warn);
  el.dictHint.textContent = es.length ? `${done} / ${es.length} 已识别` : '—';
  el.adoptBtn.hidden = !warn;
  el.dictActions.hidden = !done;

  if (!es.length) { el.dictList.innerHTML = '<div class="dict-empty">这个字体没有字符映射</div>'; return; }
  el.dictList.innerHTML = es.map((e) => {
    const cls = !e.char ? ' is-miss' : e.method === '字形名?' ? ' is-warn' : e.method === '轮廓' ? ' is-outline' : '';
    const score = e.score == null ? '' : `<span class="sc">${e.score.toFixed(2)}</span>`;
    const alt = e.method === '字形名?' ? `<span class="alt">轮廓像「${esc(e.matchChar)}」</span>` : '';
    return `<div class="dict-row${cls}" title="${esc(e.name || '')}">
      <span class="cp">${e.code}</span>
      <span class="arw">→</span>
      <span class="ch">${e.char ? esc(e.char) : '?'}</span>
      <span class="nm">${esc(e.name || '')}</span>
      ${alt}${score}
    </div>`;
  }).join('');
}

/* ---------- 文本还原 ---------- */

function unescapeText(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** 输入只有码点（U+6A4B / 6A4B）时直接转成字符 */
function expandCodepoints(s, map) {
  const toks = s.trim().split(/[\s,;，；]+/).filter(Boolean);
  if (!toks.length || !toks.every((t) => /^(U\+)?[0-9A-Fa-f]{4,6}$/.test(t))) return s;
  const cps = toks.map((t) => parseInt(t.replace(/^U\+/i, ''), 16));
  if (!cps.some((cp) => map.has(cp))) return s;
  return cps.map((cp) => String.fromCodePoint(cp)).join('');
}

function decodeText() {
  let s = el.input.value;
  if (el.optEscape.checked) s = unescapeText(s);
  s = expandCodepoints(s, state.map);

  const map = state.map;
  const unmapped = new Map();
  let hit = 0;
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    const e = map.get(cp);
    if (e) { out += e.char; hit++; } else {
      out += ch;
      if (cp > 0x7f && cp !== 0xfffd) unmapped.set(cp, (unmapped.get(cp) || 0) + 1);
    }
  }

  el.output.value = out;
  const total = [...s].length;
  el.inputHint.textContent = total ? `${fmtNum(total)} 字符 · 已还原 ${fmtNum(hit)}` : '—';
  el.outHint.textContent = total ? `已还原 ${fmtNum(hit)} / ${fmtNum(total)}` : '';
  el.outActions.hidden = !total;

  const preview = s.replace(/\s+/g, ' ').trim().slice(0, 200);
  el.obfPreview.hidden = !preview || !state.faceName;
  el.obfPreview.textContent = preview ? `原始字形：${preview}` : '';

  const missChars = [...unmapped.keys()].sort((a, b) => a - b);
  const pua = missChars.filter((cp) => cp >= 0xe000 && cp <= 0xf8ff);
  const han = missChars.filter((cp) => cp >= 0x3400 && cp <= 0x9fff);
  const other = missChars.filter((cp) => !pua.includes(cp) && !han.includes(cp));
  if (missChars.length) {
    const show = (arr) => arr.map((cp) => `<b title="U+${cp.toString(16).toUpperCase()}">${esc(String.fromCodePoint(cp))}</b>`).join('');
    el.unmappedBox.hidden = false;
    el.unmappedBox.innerHTML =
      `有 ${missChars.length} 个字符不在字典里，已原样保留：` +
      (pua.length ? `私有区 ${show(pua)} ` : '') + (han.length ? `汉字 ${show(han)} ` : '') +
      (other.length ? `其他 ${show(other)}` : '');
  } else {
    el.unmappedBox.hidden = true;
    el.unmappedBox.textContent = '';
  }
}

function dictionaryJson() {
  const o = {};
  for (const e of state.entries) if (e.char) o[e.code] = e.char;
  return JSON.stringify(o, null, 2);
}

/* ---------- 事件 ---------- */

async function loadFile(file) {
  try {
    setSrc('', '正在解析…');
    state.raw = await file.arrayBuffer();
    const f = await readUpload(file);
    applyFont(f);
  } catch (err) {
    setSrc('is-error', esc(err.message || String(err)));
    toast(err.message || String(err), true);
  }
}

const fileInput = $('fileInput');
fileInput.addEventListener('change', () => {
  const file = fileInput.files && fileInput.files[0];
  if (file) loadFile(file);
  fileInput.value = '';
});

el.fileBtn.addEventListener('click', () => fileInput.click());

el.dropZone.addEventListener('click', () => fileInput.click());
['dragenter', 'dragover'].forEach((ev) => el.dropZone.addEventListener(ev, (e) => { e.preventDefault(); el.dropZone.classList.add('is-over'); }));
['dragleave', 'drop'].forEach((ev) => el.dropZone.addEventListener(ev, (e) => { e.preventDefault(); el.dropZone.classList.remove('is-over'); }));
el.dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadFile(file);
});

el.demoBtn.addEventListener('click', () => {
  el.input.value = '\u6a5b\u6be5\u6ac3\u6c2d\u6a4b\u6bdb\u6be5\u6ab5\u6ac3';
  decodeText();
  toast('示例只是一段乱码，需要先载入对应的混淆字体才能还原');
});

el.input.addEventListener('input', decodeText);
el.optEscape.addEventListener('change', decodeText);

el.rerunBtn.addEventListener('click', buildDictionary);
el.mode.addEventListener('change', buildDictionary);
el.optVerify.addEventListener('change', buildDictionary);
el.extraCands.addEventListener('change', buildDictionary);
el.refFamily.addEventListener('change', buildDictionary);

el.adoptBtn.addEventListener('click', () => {
  let n = 0;
  for (const e of state.entries) {
    if (e.method === '字形名?' && e.matchChar && e.score >= 0.6) {
      e.char = e.matchChar; e.method = '轮廓'; n++;
    }
  }
  state.map = new Map(state.entries.filter((e) => e.char).map((e) => [e.cp, e]));
  renderDictionary();
  decodeText();
  toast(`已对 ${n} 个码点采用轮廓识别结果`);
});

el.copyBtn.addEventListener('click', () => copyText(el.output.value, () => toast('已复制还原文字'), () => toast('复制失败', true)));
el.dlTxtBtn.addEventListener('click', () => downloadBlob(new Blob([el.output.value], { type: 'text/plain;charset=utf-8' }), `${state.label || 'font'}-还原.txt`));
el.copyJsonBtn.addEventListener('click', () => copyText(dictionaryJson(), () => toast('已复制字典 JSON'), () => toast('复制失败', true)));
el.dlJsonBtn.addEventListener('click', () => downloadBlob(new Blob([dictionaryJson()], { type: 'application/json' }), `${state.label || 'font'}.font_map.json`));

decodeText();
