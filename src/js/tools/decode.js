/**
 * 字体反混淆还原 —— 页面
 *
 * 识别逻辑全在 core/font-decode.js（纯 SDK，可以单独引到 Node / 自定义页面里用），
 * 这里只管交互：选文件、跑识别、画字典表、导出。
 *
 * 两条识别路径：
 *   字形名   —— 多数混淆字体只打乱 cmap，字形名（uniXXXX / AGL 标准名）仍是真实字符
 *   字形轮廓 —— 字形名被改掉、或整张表干脆没有名字（post 3.0）时，把字形画出来跟候选字符比对
 */

import { FontDecoder } from '../core/font-decode.js';
import { toast, esc, fmtNum, sizeText, OK_EXT } from './font-source.js';
import { copyText, downloadBlob } from '../core/dom.js';
import { SITE_ROOT } from '../core/paths.js';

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

const WORKER_URL = `${SITE_ROOT}src/js/core/font-decode-worker.js?v=2`;
const PAGE = 200;        // 字典列表一屏渲染多少行

const state = {
  dec: null,
  raw: null,
  label: '',
  hash: '',
  shown: 0,
  worker: null,
  poolCache: null,   // 候选格子缓存，换字体/换参考字体就失效
  runId: 0,
  faceName: ''
};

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

function srcStateHtml(fromCache) {
  const dec = state.dec;
  const named = dec.namedCount;
  return `<span class="name">${esc(state.label)}</span>` +
    `<span>· ${esc(sizeText(state.raw.byteLength))}</span>` +
    `<span>· ${fmtNum(dec.font.numGlyphs)} 字形 / ${fmtNum(dec.codepoints.length)} 码点</span>` +
    (named ? `<span>· ${fmtNum(named)} 个字形名可用</span>` : '<span>· 无字形名，只能靠轮廓识别</span>') +
    (fromCache ? '<span>· 已用缓存字典</span>' : '');
}

function ensureWorker() {
  if (!state.worker) {
    state.worker = new Worker(WORKER_URL, { type: 'module' });
    state.worker.addEventListener('error', (e) => {
      toast(`匹配线程出错：${e.message || '未知错误'}`, true);
    });
  }
  return state.worker;
}

async function buildDictionary() {
  const dec = state.dec;
  if (!dec) return;
  const run = ++state.runId;
  const mode = el.mode.value;
  const verify = el.optVerify.checked;

  dec.applyNames(mode);
  renderDictionary();
  decodeText();

  const needOutline = mode === 'outline' || (mode === 'auto' && dec.entries.some((x) => !x.nameChar)) || verify;
  if (!needOutline) {
    el.dictHint.textContent = `${dec.entries.filter((x) => x.char).length} / ${dec.entries.length} 已识别（仅字形名）`;
    return;
  }

  // 缓存命中就直接用（模式、校验开关、参考字体、补充候选任一变了都要重算）
  const cacheKey = `${state.hash}|${mode}|${verify ? 1 : 0}|${el.refFamily.value}|${el.extraCands.value}`;
  const hit = state.hash ? await cacheGet(cacheKey) : null;
  if (hit && run === state.runId) {
    dec.applyResults(hit.results, { mode, verify });
    renderDictionary();
    decodeText();
    el.cacheHint.textContent = '字典来自本地缓存，改识别方式或补充候选会重算';
    el.dictHint.textContent = `${dec.entries.filter((e) => e.char).length} / ${dec.entries.length} 已识别（缓存）`;
    return;
  }

  el.dictHint.textContent = '正在准备候选字符…';
  let out;
  try {
    out = await dec.identify({
      mode,
      verify,
      extraCandidates: el.extraCands.value,
      refFamily: el.refFamily.value,
      worker: ensureWorker(),
      poolCache: state.poolCache,
      isAborted: () => run !== state.runId,
      onProgress: ({ phase, done, total }) => {
        if (run !== state.runId) return;
        if (phase === 'render') {
          el.dictHint.textContent = `正在渲染候选字符… ${fmtNum(done)} / ${fmtNum(total)}`;
        } else {
          const pct = Math.round((done / total) * 100);
          el.dictHint.textContent = `正在比对轮廓… ${fmtNum(done)} / ${fmtNum(total)}（${pct}%）`;
        }
      }
    });
  } catch (err) {
    el.dictHint.textContent = '比对失败';
    toast(`比对失败：${err.message || err}`, true);
    return;
  }
  if (run !== state.runId) return;

  renderDictionary();
  decodeText();

  if (out.note === 'empty-pool') {
    el.dictHint.textContent = '候选字符一个都画不出来，请检查参考字体名';
    return;
  }
  if (out.results && out.results.length) {
    cacheSet(cacheKey, { results: out.results, at: Date.now(), label: state.label });
    const secs = (out.ms / 1000).toFixed(1);
    el.dictHint.textContent =
      `${dec.entries.filter((e) => e.char).length} / ${dec.entries.length} 已识别 · ${fmtNum(out.cand)} 候选 · ${secs}s`;
  } else {
    el.dictHint.textContent = `${dec.entries.filter((e) => e.char).length} / ${dec.entries.length} 已识别`;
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
      <span class="cp">${esc(e.code)}</span>
      <span class="arw">→</span>
      <span class="ch">${e.char ? esc(e.char) : '?'}</span>
      <span class="nm">${esc(e.name || '')}</span>
      ${alt}${sc}
    </div>`;
}

function renderDictionary() {
  const dec = state.dec;
  const es = dec ? dec.entries : [];
  const done = es.filter((e) => e.char).length;
  const warn = es.filter((e) => e.method === '字形名?' || e.method === '轮廓?').length;
  el.stTotal.textContent = es.length ? fmtNum(es.length) : '—';
  el.stDone.textContent = es.length ? fmtNum(done) : '—';
  el.stMiss.textContent = es.length ? fmtNum(es.length - done) : '—';
  el.stWarn.textContent = es.length ? fmtNum(warn) : '—';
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

function catOf(cp) {
  if (cp >= 0xe000 && cp <= 0xf8ff) return 'pua';
  if (cp >= 0x3400 && cp <= 0x9fff) return 'han';
  return 'other';
}

function decodeText() {
  if (!state.dec) {
    el.output.value = '';
    el.outActions.hidden = true;
    el.inputHint.textContent = '—';
    el.outHint.textContent = '';
    el.obfPreview.hidden = true;
    el.unmappedBox.hidden = true;
    return;
  }

  const r = state.dec.decode(el.input.value, {
    unescape: el.optEscape.checked,
    hex: el.optHex.checked
  });

  el.output.value = r.text;
  el.inputHint.textContent = r.total ? `${fmtNum(r.total)} 字符 · 已还原 ${fmtNum(r.hit)}` : '—';
  el.outHint.textContent = r.total ? `已还原 ${fmtNum(r.hit)} / ${fmtNum(r.total)}` : '';
  el.outActions.hidden = !r.total;

  // 预览要画「解完转义之后」的那串字，才是网站上看到的原始字形
  const preview = r.source.replace(/\s+/g, ' ').trim().slice(0, 200);
  el.obfPreview.hidden = !preview || !state.faceName;
  el.obfPreview.textContent = preview ? `原始字形：${preview}` : '';

  if (r.unmapped.length) {
    // 未识别的要分三类展示，一眼能看出是私有区漏了还是汉字漏了
    const groups = { pua: [], han: [], other: [] };
    for (const m of r.unmapped) groups[catOf(m.cp)].push(m);
    const show = (arr) => arr
      .map((m) => `<b title="U+${m.cp.toString(16).toUpperCase()} ×${m.count}">${esc(m.ch)}</b>`)
      .join('');
    el.unmappedBox.hidden = false;
    el.unmappedBox.innerHTML = `有 ${r.unmapped.length} 个字符不在字典里，已原样保留：` +
      (groups.pua.length ? `私有区 ${show(groups.pua)} ` : '') +
      (groups.han.length ? `汉字 ${show(groups.han)} ` : '') +
      (groups.other.length ? `其他 ${show(groups.other)}` : '');
  } else {
    el.unmappedBox.hidden = true;
    el.unmappedBox.textContent = '';
  }
}

/* ---------- 导出 ---------- */

function dictionaryText() {
  return state.dec ? state.dec.json(el.format.value) : '{}';
}

/* ---------- 事件 ---------- */

async function loadFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!OK_EXT.includes(ext)) {
    const msg = ext === 'woff2' ? 'WOFF2 需要 brotli 解压，请先另存为 ttf / otf / woff' : `不支持 .${ext} 文件`;
    setSrc('is-error', esc(msg));
    toast(msg, true);
    return;
  }
  try {
    setSrc('', '正在解析…');
    el.cacheHint.textContent = '';
    const raw = await file.arrayBuffer();
    const label = file.name.replace(/\.[^.]+$/, '');
    const dec = await FontDecoder.load(raw, { label, refFamily: el.refFamily.value });
    state.dec = dec;
    state.raw = raw;
    state.label = label;
    state.hash = await dec.hash();
    state.shown = 0;
    state.poolCache = null;
    dec.buildEntries();
    el.rerunBtn.disabled = false;
    setSrc('is-done', srcStateHtml(false));
    installPreview();
    buildDictionary();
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
  if (!state.dec) {
    toast('先选一个字体，示例按当前字典生成', true);
    return;
  }
  const pick = state.dec.entries.filter((e) => e.cp > 0x20)
    .slice(0, 12)
    .map((e) => String.fromCodePoint(e.cp))
    .join('');
  if (!pick) {
    toast('这张字体没有可用码点', true);
    return;
  }
  el.input.value = pick;
  decodeText();
  toast('已按当前字典填入示例码点');
});

el.clearBtn.addEventListener('click', () => {
  el.input.value = '';
  state.runId++;
  state.dec = null;
  state.raw = null;
  state.label = '';
  state.hash = '';
  state.shown = 0;
  state.poolCache = null;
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
el.refFamily.addEventListener('change', () => { state.shown = 0; state.poolCache = null; buildDictionary(); });

el.adoptBtn.addEventListener('click', () => {
  let n = 0;
  for (const e of state.dec.entries) {
    if ((e.method === '字形名?' || e.method === '轮廓?') && e.matchChar) {
      e.char = e.matchChar;
      e.method = '轮廓';
      n++;
    }
  }
  state.dec.rebuildMap();
  renderDictionary();
  decodeText();
  toast(`已对 ${n} 个码点采用轮廓识别结果`);
});

el.copyBtn.addEventListener('click', () => copyText(el.output.value, () => toast('已复制还原文字'), () => toast('复制失败', true)));
el.dlTxtBtn.addEventListener('click', () => downloadBlob(new Blob([el.output.value], { type: 'text/plain;charset=utf-8' }), `${state.label || 'font'}-还原.txt`));
el.copyJsonBtn.addEventListener('click', () => copyText(dictionaryText(), () => toast('已复制字典 JSON'), () => toast('复制失败', true)));
el.dlJsonBtn.addEventListener('click', () => downloadBlob(new Blob([dictionaryText()], { type: 'application/json' }), `${state.label || 'font'}.font_map.json`));

decodeText();