/**
 * 字体反混淆还原
 *
 * 网站做字体反爬时，会把页面里的字换成私有区码点或生僻字，再配一张自定义字体把它们画回原样，
 * 于是人眼看着正常、复制出来全是乱码。这里给它反编译回去。
 *
 * 两条识别路径：
 *   字形名   —— 多数混淆字体只打乱 cmap，字形名（uniXXXX / AGL 标准名）仍是真实字符
 *   字形轮廓 —— 字形名被改掉、或整张表干脆没有名字（post 3.0，网页字体里很常见）时，
 *               把每个字形画出来，与候选字符的渲染结果比对
 *
 * 候选池 = 字形名解析出的字符 ∪ GB2312 一二级 ∪ ASCII ∪ 用户补充，
 * 所以没有字形名的字体也能靠轮廓认。
 */

import { readUpload, toast, esc, fmtNum, gb2312Chars } from './font-source.js';
import { copyText, downloadBlob } from '../core/dom.js';

const $ = (id) => document.getElementById(id);

const el = {
  fileBtn: $('fileBtn'),
  fileInput: $('fileInput'),
  demoBtn: $('demoBtn'),
  clearBtn: $('clearBtn'),
  srcState: $('srcState'),
  dropZone: $('dropZone'),
  cacheHint: $('cacheHint'),
  input: $('input'),
  inputHint: $('inputHint'),
  optEscape: $('optEscape'),
  optHex: $('optHex'),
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
  moreBtn: $('moreBtn'),
  dictActions: $('dictActions'),
  format: $('format'),
  copyJsonBtn: $('copyJsonBtn'),
  dlJsonBtn: $('dlJsonBtn')
};

const OUT = 32;          // 与 worker 一致的归一化格子数
const PAGE = 200;        // 字典列表一屏渲染多少行

const state = {
  font: null,
  raw: null,
  label: '',
  entries: [],       // { cp, gid, name, code, nameChar, matchChar, score, margin, char, method }
  map: new Map(),    // cp -> entry
  shown: 0,          // 字典列表已渲染行数
  worker: null,
  running: false,
  runId: 0,
  faceName: '',
  cacheKey: ''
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
  return AGL[base] || null;
}

/* ---------- 候选字符渲染（主线程：要用系统字体） ---------- */

let cRender, xRender, cSmall, xSmall;
function renderCanvas() {
  if (!cRender) {
    cRender = document.createElement('canvas');
    cRender.width = cRender.height = 64;
    xRender = cRender.getContext('2d', { willReadFrequently: true });
    cSmall = document.createElement('canvas');
    cSmall.width = cSmall.height = OUT;
    xSmall = cSmall.getContext('2d', { willReadFrequently: true });
  }
  return { xRender, xSmall };
}

/** 单个候选字符 → 32×32 灰度格子；画不出来返回 null */
function renderCharGrid(ch, family) {
  const { xRender: cx, xSmall: cxs } = renderCanvas();
  const R = 64;
  cx.setTransform(1, 0, 0, 1, 0, 0);
  cx.clearRect(0, 0, R, R);
  cx.font = `${Math.round(R * 0.78)}px ${family}`;
  cx.textBaseline = 'alphabetic';
  cx.fillStyle = '#000';
  try { cx.fillText(ch, R * 0.1, R * 0.8); } catch (e) { return null; }

  const img = cx.getImageData(0, 0, R, R).data;
  let x0 = R, y0 = R, x1 = -1, y1 = -1;
  for (let y = 0; y < R; y++) {
    for (let x = 0; x < R; x++) {
      if (img[(y * R + x) * 4 + 3] > 40) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const s = OUT / Math.max(w, h);
  const dw = Math.max(1, w * s);
  const dh = Math.max(1, h * s);
  cxs.clearRect(0, 0, OUT, OUT);
  cxs.drawImage(cRender, x0, y0, w, h, (OUT - dw) / 2, (OUT - dh) / 2, dw, dh);
  const d = cxs.getImageData(0, 0, OUT, OUT).data;
  const grid = new Uint8Array(OUT * OUT);
  for (let i = 0; i < grid.length; i++) grid[i] = d[i * 4 + 3];
  return grid;
}

/** 候选池：字形名解析出的字符 + GB2312 + ASCII + 用户补充 */
function candidateChars() {
  const set = new Set();
  for (const e of state.entries) if (e.nameChar) set.add(e.nameChar);
  for (let c = 0x20; c <= 0x7e; c++) set.add(String.fromCharCode(c));
  for (const ch of gb2312Chars(12)) set.add(ch);
  for (const ch of el.extraCands.value) if (ch.trim()) set.add(ch);
  return [...set];
}

/* ---------- 字典缓存（按文件内容哈希） ---------- */

const DB_NAME = 'font-glyph-decode';
const STORE = 'dict';

function openDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('no idb'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('idb open failed'));
  });
}

async function hashOf(buffer) {
  if (crypto && crypto.subtle && crypto.subtle.digest) {
    const buf = await crypto.subtle.digest('SHA-256', buffer.slice(0));
    return [...new Uint8Array(buf)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // 没有 SubtleCrypto（非安全上下文）时退化为抽样哈希，够区分文件
  const u8 = new Uint8Array(buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < u8.length; i += 7) {
    h ^= u8[i];
    h = (h * 0x01000193) >>> 0;
  }
  return `f${h.toString(16)}-${u8.length}`;
}

async function cacheGet(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (e) {
    return null;
  }
}

async function cacheSet(key, value) {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
  } catch (e) { /* 存不进就算了 */ }
}

/* ---------- 界面 ---------- */

function setSrc(cls, html) {
  el.srcState.className = 'src-state' + (cls ? ` ${cls}` : '');
  el.srcState.innerHTML = html;
}

function fontFormat(buf) {
  const t = new Uint8Array(buf, 0, 4);
  const tag = String.fromCharCode(t[0], t[1], t[2], t[3]);
  if (tag === 'wOFF') return 'woff';
  if (tag === 'wOF2') return 'woff2';
  if (tag === 'OTTO') return 'opentype';
  return 'truetype';
}

/** 用原始文件注册 @font-face，让「原始字形」预览画出网站上看起来的样子 */
async function installPreview() {
  try {
    const old = document.getElementById('obf-face-style');
    if (old) { if (old.dataset.url) URL.revokeObjectURL(old.dataset.url); old.remove(); }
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

/* ---------- 识别 ---------- */

function applyFont(f, rawBuffer, fromCache) {
  state.font = f.font;
  state.raw = rawBuffer;
  state.label = f.label;
  const cmap = f.font.tables.cmap.glyphIndexMap || {};
  const named = Object.keys(cmap).filter((k) => {
    const g = f.font.glyphs.get(cmap[k]);
    return g && glyphNameToChar(g.name);
  }).length;
  setSrc('is-done',
    `<span class="name">${esc(f.label)}</span>` +
    `<span>· ${esc(f.sub || '')}</span>` +
    `<span>· ${fmtNum(f.font.numGlyphs)} 字形 / ${fmtNum(Object.keys(cmap).length)} 码点</span>` +
    (named ? `<span>· ${fmtNum(named)} 个字形名可用</span>` : '<span>· 无字形名，只能靠轮廓识别</span>') +
    (fromCache ? '<span>· 已用缓存字典</span>' : ''));
  el.rerunBtn.disabled = false;
  installPreview();
  buildDictionary();
}

async function startWorker(payload, transfer) {
  if (!state.worker) {
    state.worker = new Worker('./src/js/tools/decode-worker.js?v=3');
    state.worker.onmessage = onWorkerMessage;
    state.worker.onerror = (e) => {
      toast(`匹配线程出错：${e.message || '未知错误'}`, true);
      state.running = false;
    };
  }
  try {
    state.worker.postMessage(payload, transfer);
  } catch (err) {
    state.running = false;
    toast(`启动比对失败：${err.message || err}`, true);
    el.dictHint.textContent = '比对失败';
  }
}

function onWorkerMessage(e) {
  const msg = e.data;
  if (!msg) return;
  if (msg.type === 'progress') {
    const pct = Math.round((msg.done / msg.total) * 100);
    el.dictHint.textContent = `正在比对轮廓… ${msg.done} / ${msg.total}（${pct}%）`;
    return;
  }
  if (msg.type === 'error') {
    state.running = false;
    toast(`比对失败：${msg.message}`, true);
    el.dictHint.textContent = '比对失败';
    return;
  }
  if (msg.type === 'done') {
    state.running = false;
    finishDictionary(msg);
  }
}

async function buildDictionary() {
  if (!state.font) return;
  const run = ++state.runId;
  const mode = el.mode.value;
  const verify = el.optVerify.checked;
  const cmap = state.font.tables.cmap.glyphIndexMap || {};

  state.entries = Object.keys(cmap).map((k) => {
    const gid = cmap[k];
    const glyph = state.font.glyphs.get(gid);
    const name = glyph ? glyph.name : '';
    return {
      cp: Number(k), gid, name,
      code: 'U+' + Number(k).toString(16).toUpperCase().padStart(4, '0'),
      nameChar: glyphNameToChar(name),
      matchChar: null, score: null, margin: null, char: null, method: ''
    };
  }).sort((a, b) => a.cp - b.cp);

  // 先按字形名落一版，轮廓结果回来再合并
  settleNames(mode);
  rebuildMap();
  renderDictionary();
  decodeText();

  const needOutline = mode === 'outline' || (mode === 'auto' && state.entries.some((x) => !x.nameChar)) || verify;
  if (!needOutline) {
    el.dictHint.textContent = `${state.entries.filter((x) => x.char).length} / ${state.entries.length} 已识别（仅字形名）`;
    return;
  }

  // 缓存命中就直接用（但模式变了要重算）
  const cacheKey = `${state.cacheKey}|${mode}|${verify ? 1 : 0}|${el.refFamily.value}|${el.extraCands.value.length}`;
  if (state.cacheKey) {
    const hit = await cacheGet(cacheKey);
    if (hit && run === state.runId) {
      applyMatch(hit.results, mode, verify);
      el.cacheHint.textContent = '字典来自本地缓存，改识别方式或补充候选会重算';
      el.dictHint.textContent = `${state.entries.filter((e) => e.char).length} / ${state.entries.length} 已识别（缓存）`;
      return;
    }
  }

  const cands = candidateChars();
  const family = el.refFamily.value.trim() || 'sans-serif';
  const sig = `${family}|${cands.length}|${el.extraCands.value.length}`;
  let raw;
  let keepChars;

  if (state.candCache && state.candCache.sig === sig) {
    ({ raw, keepChars } = state.candCache);
  } else {
    el.dictHint.textContent = `正在渲染 ${fmtNum(cands.length)} 个候选字符…`;
    const stride = OUT * OUT;
    raw = new Uint8Array(cands.length * stride);
    keepChars = [];
    for (let i = 0; i < cands.length; i++) {
      const grid = renderCharGrid(cands[i], family);
      if (!grid) continue;
      raw.set(grid, keepChars.length * stride);
      keepChars.push(cands[i]);
      // 用 setTimeout 而不是 rAF：标签页在后台时 rAF 会被节流到几乎没有
      if ((i & 511) === 511) {
        el.dictHint.textContent = `正在渲染候选字符… ${i + 1} / ${cands.length}`;
        await new Promise((r) => setTimeout(r, 0));
        if (run !== state.runId) return;
      }
    }
    raw = raw.slice(0, keepChars.length * stride);
    state.candCache = { sig, raw, keepChars };
  }

  if (!keepChars.length) {
    el.dictHint.textContent = '候选字符一个都画不出来，请检查参考字体名';
    return;
  }

  state.running = true;
  state.cacheKeyOfRun = cacheKey;
  el.dictHint.textContent = `正在比对轮廓… 0 / ${state.entries.length}`;
  const payload = {
    type: 'match',
    buffer: state.raw.slice(0),
    chars: keepChars,
    raw: raw.slice().buffer,   // 拷贝一份再转移，缓存里的那份留着给下次用
    mode,
    verify
  };
  startWorker(payload, [payload.buffer, payload.raw]);
}

function settleNames(mode) {
  for (const e of state.entries) {
    if (mode !== 'outline' && e.nameChar) {
      e.char = e.nameChar;
      e.method = '字形名';
    } else {
      e.char = null;
      e.method = '';
    }
  }
}

function rebuildMap() {
  state.map = new Map(state.entries.filter((e) => e.char).map((e) => [e.cp, e]));
}

function applyMatch(results, mode, verify) {
  const byCp = new Map(results.map((r) => [r.cp, r]));
  for (const e of state.entries) {
    const r = byCp.get(e.cp);
    if (!r) {
      if (mode === 'outline') { e.char = null; e.method = ''; }
      continue;
    }
    e.matchChar = r.char;
    e.score = r.score;
    e.margin = r.margin;
    const usable = r.score >= 0.62;
    const shaky = r.margin < 0.04;   // 与第二名太接近，等于没认准

    if (mode === 'outline') {
      e.char = usable ? r.char : null;
      e.method = usable ? (shaky ? '轮廓?' : '轮廓') : '';
      continue;
    }
    if (e.nameChar) {
      // 字形名对应的字在前三名里拿到的分数：跟最佳只差一点就不算可疑（I / l 裁掉空白后几乎同形），
      // 最佳自己也必须足够像（≥ 0.85），否则只是没认出来，不能反过来怀疑字形名
      const i = r.top ? r.top.indexOf(e.nameChar) : -1;
      const nameScore = i >= 0 ? r.scores[i] : -1;
      const conflict = r.char !== e.nameChar && r.score >= 0.85 && r.score - nameScore >= 0.08;
      e.char = e.nameChar;
      e.method = conflict ? '字形名?' : '字形名';
    } else if (usable) {
      e.char = r.char;
      e.method = shaky ? '轮廓?' : '轮廓';
    } else {
      e.char = null;
      e.method = '';
    }
  }
  state.map = new Map(state.entries.filter((e) => e.char).map((e) => [e.cp, e]));
  renderDictionary();
  decodeText();
}

async function finishDictionary(msg) {
  const mode = el.mode.value;
  const verify = el.optVerify.checked;
  if (msg.note === 'empty-pool') {
    el.dictHint.textContent = '候选字符为空';
    return;
  }
  if (msg.results && msg.results.length) {
    applyMatch(msg.results, mode, verify);
    if (state.cacheKeyOfRun) {
      cacheSet(state.cacheKeyOfRun, { results: msg.results, at: Date.now(), label: state.label });
    }
    const secs = (msg.ms / 1000).toFixed(1);
    el.dictHint.textContent = `${state.entries.filter((e) => e.char).length} / ${state.entries.length} 已识别 · ${fmtNum(msg.cand)} 候选 · ${secs}s`;
  } else {
    // 只靠字形名的情况
    settleNames(mode);
    state.map = new Map(state.entries.filter((e) => e.char).map((e) => [e.cp, e]));
    renderDictionary();
    decodeText();
    el.dictHint.textContent = `${state.entries.filter((e) => e.char).length} / ${state.entries.length} 已识别`;
  }
}

/* ---------- 字典列表（分页渲染，几千行也不会卡） ---------- */

function rowHtml(e) {
  const shaky = e.method === '轮廓?' || e.method === '字形名?';
  const cls = !e.char ? ' is-miss' : shaky ? ' is-warn' : e.method === '轮廓' ? ' is-outline' : '';
  const sc = e.score == null ? '' : `<span class="sc">${e.score.toFixed(2)}${e.margin != null && e.margin < 0.04 ? '⚠' : ''}</span>`;
  const alt = e.method === '字形名?' ? `<span class="alt">轮廓像「${esc(e.matchChar)}」</span>`
    : e.method === '轮廓?' ? `<span class="alt">第二名很接近</span>` : '';
  return `<div class="dict-row${cls}" title="${esc(e.name || '')}${e.margin != null ? ` · 领先第二名 ${e.margin.toFixed(2)}` : ''}">
      <span class="cp">${e.code}</span>
      <span class="arw">→</span>
      <span class="ch">${e.char ? esc(e.char) : '?'}</span>
      <span class="nm">${esc(e.name || '')}</span>
      ${alt}${sc}
    </div>`;
}

function renderDictionary() {
  const es = state.entries;
  const done = es.filter((e) => e.char).length;
  const warn = es.filter((e) => e.method === '字形名?' || e.method === '轮廓?').length;
  el.stTotal.textContent = fmtNum(es.length);
  el.stDone.textContent = fmtNum(done);
  el.stMiss.textContent = fmtNum(es.length - done);
  el.stWarn.textContent = fmtNum(warn);
  el.adoptBtn.hidden = !warn;
  el.dictActions.hidden = !done;

  if (!es.length) {
    el.dictList.innerHTML = '<div class="dict-empty">这个字体没有字符映射</div>';
    el.moreBtn.hidden = true;
    return;
  }
  state.shown = Math.min(Math.max(PAGE, state.shown), es.length);
  el.dictList.innerHTML = es.slice(0, state.shown).map(rowHtml).join('');
  el.moreBtn.hidden = state.shown >= es.length;
  el.moreBtn.textContent = `显示更多（${fmtNum(state.shown)} / ${fmtNum(es.length)}）`;
}

el.moreBtn.addEventListener('click', () => {
  state.shown += PAGE * 2;
  renderDictionary();
});

/* ---------- 文本还原 ---------- */

function unescapeText(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** 整行都是码点时按码点解析；要求「U+」前缀，避免把 2024 这种数字当码点 */
function expandCodepoints(s, map) {
  const toks = s.trim().split(/[\s,;，；]+/).filter(Boolean);
  const allPrefixed = toks.length > 0 && toks.every((t) => /^U\+[0-9A-Fa-f]{4,6}$/.test(t));
  if (!allPrefixed && !el.optHex.checked) return s;
  const cps = toks.map((t) => parseInt(t.replace(/^U\+/i, ''), 16));
  if (cps.some((cp) => !Number.isFinite(cp))) return s;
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

/* ---------- 导出 ---------- */

function dictionaryText() {
  const fmt = el.format.value;
  const es = state.entries.filter((e) => e.char);
  if (fmt === 'reverse') {
    const o = {};
    for (const e of es) o[e.char] = e.code.replace('U+', '0x').toLowerCase();
    return JSON.stringify(o, null, 2);
  }
  const o = {};
  for (const e of es) {
    const key = fmt === 'uplus' ? e.code
      : fmt === 'hex' ? '0x' + e.cp.toString(16).toLowerCase()
        : String(e.cp);
    o[key] = e.char;
  }
  return JSON.stringify(o, null, 2);
}

/* ---------- 事件 ---------- */

async function loadFile(file) {
  try {
    setSrc('', '正在解析…');
    el.cacheHint.textContent = '';
    const raw = await file.arrayBuffer();
    const f = await readUpload(file);
    state.cacheKey = await hashOf(raw);
    state.shown = 0;
    applyFont(f, raw, false);
  } catch (err) {
    setSrc('is-error', esc(err.message || String(err)));
    toast(err.message || String(err), true);
  }
}

el.fileInput.addEventListener('change', () => {
  const file = el.fileInput.files && el.fileInput.files[0];
  if (file) loadFile(file);
  el.fileInput.value = '';
});

el.fileBtn.addEventListener('click', () => el.fileInput.click());
el.dropZone.addEventListener('click', () => el.fileInput.click());
['dragenter', 'dragover'].forEach((ev) => el.dropZone.addEventListener(ev, (e) => { e.preventDefault(); el.dropZone.classList.add('is-over'); }));
['dragleave', 'drop'].forEach((ev) => el.dropZone.addEventListener(ev, (e) => { e.preventDefault(); el.dropZone.classList.remove('is-over'); }));
el.dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadFile(file);
});

/** 示例：从当前字典里取前若干码点，任何字体都能自解释 */
el.demoBtn.addEventListener('click', () => {
  const pick = state.entries.filter((e) => e.cp > 0x20)
    .slice(0, 12)
    .map((e) => String.fromCodePoint(e.cp))
    .join('');
  if (!pick) {
    toast('先选一个字体，示例按当前字典生成', true);
    return;
  }
  el.input.value = pick;
  decodeText();
  toast('已按当前字典填入示例码点');
});

el.clearBtn.addEventListener('click', () => {
  el.input.value = '';
  state.runId++;
  state.entries = [];
  state.map = new Map();
  state.font = null;
  state.raw = null;
  state.cacheKey = '';
  state.shown = 0;
  el.rerunBtn.disabled = true;
  el.dictList.innerHTML = '';
  el.dictActions.hidden = true;
  el.adoptBtn.hidden = true;
  el.moreBtn.hidden = true;
  el.output.value = '';
  el.obfPreview.hidden = true;
  el.cacheHint.textContent = '';
  el.dictHint.textContent = '—';
  ['stTotal', 'stDone', 'stMiss', 'stWarn'].forEach((id) => { el[id].textContent = '—'; });
  setSrc('', '还没选字体');
  decodeText();
});

el.input.addEventListener('input', decodeText);
el.optEscape.addEventListener('change', decodeText);
el.optHex.addEventListener('change', decodeText);

el.rerunBtn.addEventListener('click', () => { state.shown = 0; buildDictionary(); });
el.mode.addEventListener('change', () => { state.shown = 0; buildDictionary(); });
el.optVerify.addEventListener('change', () => { state.shown = 0; buildDictionary(); });
el.extraCands.addEventListener('change', () => { state.shown = 0; buildDictionary(); });
el.refFamily.addEventListener('change', () => { state.shown = 0; buildDictionary(); });

el.adoptBtn.addEventListener('click', () => {
  let n = 0;
  for (const e of state.entries) {
    if ((e.method === '字形名?' || e.method === '轮廓?') && e.matchChar) {
      e.char = e.matchChar;
      e.method = '轮廓';
      n++;
    }
  }
  state.map = new Map(state.entries.filter((e) => e.char).map((e) => [e.cp, e]));
  renderDictionary();
  decodeText();
  toast(`已对 ${n} 个码点采用轮廓识别结果`);
});

el.copyBtn.addEventListener('click', () => copyText(el.output.value, () => toast('已复制还原文字'), () => toast('复制失败', true)));
el.dlTxtBtn.addEventListener('click', () => downloadBlob(new Blob([el.output.value], { type: 'text/plain;charset=utf-8' }), `${state.label || 'font'}-还原.txt`));
el.copyJsonBtn.addEventListener('click', () => copyText(dictionaryText(), () => toast('已复制字典 JSON'), () => toast('复制失败', true)));
el.dlJsonBtn.addEventListener('click', () => downloadBlob(new Blob([dictionaryText()], { type: 'application/json' }), `${state.label || 'font'}.font_map.json`));

decodeText();