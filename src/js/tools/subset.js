/**
 * 字体子集生成器
 *
 * 流程：选字体 → 输入/勾选要保留的字 → 查 cmap 得命中与缺字 → 重新写 glyf 打包成 TTF
 * → 给出体积对比、@font-face 片段和字符清单。
 */

import { downloadBlob as download, escHtml as esc, safeName, size as sizeText } from '../core/dom.js';
import { gb2312Chars, gb2312Symbols } from '../core/gb2312.js';
import { createStore, localPersist } from '../core/signal.js';
import { bindAll } from '../core/bind.js';
import { toast, fmtNum, createFontSource } from './page-kit.js';
import { buildSubset } from './subset-build.js';

const $ = (id) => document.getElementById(id);

const el = {
  libSelect: $('libSelect'),
  localBtn: $('localBtn'),
  fileBtn: $('fileBtn'),
  srcState: $('srcState'),
  dropZone: $('dropZone'),
  text: $('text'),
  charHint: $('charHint'),
  charSets: $('charSets'),
  outOpts: $('outOpts'),
  familyName: $('familyName'),
  missingCard: $('missingCard'),
  missingHint: $('missingHint'),
  missingBox: $('missingBox'),
  stUnique: $('stUnique'),
  stHit: $('stHit'),
  stMiss: $('stMiss'),
  stSrc: $('stSrc'),
  stOut: $('stOut'),
  stRatio: $('stRatio'),
  buildBtn: $('buildBtn'),
  outBox: $('outBox'),
  dlBtn: $('dlBtn'),
  copyCssBtn: $('copyCssBtn'),
  copyListBtn: $('copyListBtn'),
  cssBox: $('cssBox'),
  buildHint: $('buildHint')
};

const state = {
  libData: null,
  font: null,
  buffer: null,
  label: '',
  meta: '',
  out: null,          // { buffer, family, mapped, missing, blank }
  cssText: ''
};

/**
 * 输出选项：两个开关都是「写不写进去」的取舍，跟字体无关，记住下次用同一套。
 * 不放在 state 里 —— state 是这次处理的运行态，配置项要能跨次保留。
 */
const cfg = createStore(
  { ascii: true, blank: true },
  { persist: localPersist('subset:settings'), version: 1 }
);

const cache = { gb1: null, gb2: null, punct: null };

/* ---------- 字符集 ---------- */

function charsOfSet(key) {
  if (key === 'gb1') return cache.gb1 || (cache.gb1 = gb2312Chars(1));
  if (key === 'gb2') return cache.gb2 || (cache.gb2 = gb2312Chars(2));
  if (key === 'gb12') return charsOfSet('gb1').concat(charsOfSet('gb2'));
  if (key === 'punct') return cache.punct || (cache.punct = gb2312Symbols());
  if (key === 'ascii') {
    const out = [];
    for (let c = 0x20; c <= 0x7e; c++) out.push(String.fromCharCode(c));
    return out;
  }
  return [];
}

function asciiExtras() {
  const out = [];
  for (let c = 0x20; c <= 0x7e; c++) out.push(c);
  return out;
}

/** 文案 → 码点数组（去重、排序） */
function currentCps() {
  const set = new Set();
  for (const ch of el.text.value) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (cp < 0x20 || cp === 0x7f) continue;
    set.add(cp);
  }
  if (cfg.get('ascii')) {
    // 只补这套字体真有的 ASCII，否则缺字清单会被 94 个英文字符灌满
    const cmap = state.font ? state.font.tables.cmap.glyphIndexMap || {} : null;
    for (const cp of asciiExtras()) {
      if (cmap && cmap[cp] === undefined) continue;
      set.add(cp);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/* ---------- 界面状态 ---------- */

function setSrc(cls, html) {
  src.setSrc(cls, html);
}

function invalidateOut() {
  state.out = null;
  state.cssText = '';
  el.outBox.hidden = true;
  el.cssBox.hidden = true;
  el.stOut.textContent = '—';
  el.stRatio.textContent = '—';
  el.buildHint.textContent = '';
}

function applyFont(f) {
  state.font = f.font;
  state.buffer = f.buffer;
  state.label = f.label;
  state.meta = f.sub || '';
  el.familyName.placeholder = `留空自动用「${f.label} 子集」`;
  const cjk = Object.keys(f.font.tables.cmap.glyphIndexMap || {}).filter((cp) => +cp >= 0x4e00 && +cp <= 0x9fff).length;
  setSrc('is-done',
    `<span class="name">${esc(f.label)}</span>` +
    `<span>· ${esc(f.sub || '')}</span>` +
    `<span>· ${fmtNum(f.font.numGlyphs)} 字形 / ${fmtNum(Object.keys(f.font.tables.cmap.glyphIndexMap).length)} 码点（汉字 ${fmtNum(cjk)}）</span>` +
    (f.note ? `<span>· ${esc(f.note)}</span>` : ''));
  el.stSrc.textContent = sizeText(f.buffer.byteLength);
  el.buildBtn.disabled = false;
  invalidateOut();
  refreshStats();
}

/* ---------- 载入字体 ---------- */

/** 字体来源交给 page-kit 装配；本页与查看器、字帖共用「上次用过的字体」 */
const src = createFontSource({
  srcState: el.srcState,
  select: el.libSelect,
  localBtn: el.localBtn,
  fileBtn: el.fileBtn,
  dropZone: el.dropZone,
  lastKeys: ['fontviewer:last-font', 'copybook:last-font'],
  onFont: applyFont
});

/* ---------- 统计 ---------- */

function refreshStats() {
  const cps = currentCps();
  el.charHint.textContent = `${fmtNum(cps.length)} 个不重复字符`;
  el.stUnique.textContent = fmtNum(cps.length);

  if (!state.font) {
    el.stHit.textContent = '0';
    el.stMiss.textContent = '0';
    el.missingCard.hidden = true;
    el.buildBtn.disabled = true;
    return;
  }

  const cmap = state.font.tables.cmap.glyphIndexMap || {};
  const hit = [];
  const miss = [];
  for (const cp of cps) (cmap[cp] !== undefined ? hit : miss).push(cp);

  el.stHit.textContent = fmtNum(hit.length);
  el.stMiss.textContent = fmtNum(miss.length);
  el.buildBtn.disabled = !hit.length;

  el.missingCard.hidden = !miss.length;
  if (miss.length) {
    el.missingHint.textContent = `${fmtNum(miss.length)} 个字符这套字体里没有，打包后会缺失`;
    el.missingBox.innerHTML =
      `<b>${fmtNum(miss.length)} 字</b>缺少字形，网页渲染时会回退到系统字体：` +
      `<span class="chars">${esc(miss.slice(0, 400).map((c) => String.fromCodePoint(c)).join(''))}${miss.length > 400 ? ' …' : ''}</span>`;
  }
}

/* ---------- 生成 ---------- */

function build() {
  if (!state.font) { toast('先选一款字体', true); return; }
  const cps = currentCps();
  if (!cps.length) { toast('先输入要保留的文字', true); return; }

  el.buildBtn.disabled = true;
  el.buildHint.textContent = '正在生成…';

  setTimeout(() => {
    try {
      const family = (el.familyName.value || '').trim() || `${state.label} 子集`;
      const res = buildSubset(state.font, cps, { family });

      const blankSet = new Set(res.blank);
      // 勾了「空字形也写入」就照原样保留；没勾则把它们从字体里去掉
      let out = res;
      if (!cfg.get('blank') && blankSet.size) {
        out = buildSubset(state.font, res.mapped.filter((cp) => !blankSet.has(cp)), { family });
      }

      state.out = out;
      const size = out.buffer.byteLength;
      const fileName = `${safeName(family)}-${out.mapped.length}字.ttf`;
      state.fileName = fileName;
      el.stOut.textContent = sizeText(size);
      el.stRatio.textContent = state.buffer ? `${Math.max(1, Math.round(size / state.buffer.byteLength * 100))}%` : '—';

      state.cssText = [
        '@font-face {',
        `  font-family: "${family}";`,
        `  src: url("./${fileName}") format("truetype");`,
        '  font-display: swap;',
        '}',
        '',
        `body { font-family: "${family}", system-ui, sans-serif; }`
      ].join('\n');
      el.cssBox.textContent = state.cssText;
      el.cssBox.hidden = false;
      el.outBox.hidden = false;
      el.buildHint.textContent =
        `已打包 ${fmtNum(out.mapped.length)} 字 · ${sizeText(size)}` +
        (blankSet.size ? ` · 其中 ${blankSet.size} 个是空字形` : '') +
        ` · 原字体 ${sizeText(state.buffer.byteLength)}`;
    } catch (err) {
      el.buildHint.textContent = `生成失败：${err.message}`;
      toast(`生成失败：${err.message}`, true);
    } finally {
      el.buildBtn.disabled = false;
    }
  }, 16);
}

/* ---------- 事件 ---------- */

let timer = 0;
el.text.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(() => { refreshStats(); invalidateOut(); }, 160);
});
bindAll(el.outOpts, cfg);
// 开关只影响「生成什么」，已生成的结果立刻作废，避免拿旧结果下载
cfg.subscribe(() => { refreshStats(); invalidateOut(); });

el.charSets.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  const key = btn.dataset.charset;
  if (key === 'clear') {
    el.text.value = '';
  } else {
    const add = charsOfSet(key);
    const have = new Set(el.text.value);
    let s = '';
    for (const ch of add) if (!have.has(ch)) { s += ch; have.add(ch); }
    // 中文按字连排，ASCII 之间补空格方便阅读
    el.text.value = el.text.value.replace(/\s+$/, '') + (el.text.value.trim() ? (key === 'ascii' ? '\n' : '') : '') + s;
  }
  refreshStats();
  invalidateOut();
});

el.buildBtn.addEventListener('click', build);

el.dlBtn.addEventListener('click', () => {
  if (!state.out) return;
  download(new Blob([state.out.buffer], { type: 'font/ttf' }), state.fileName || `${safeName(state.out.family)}-${state.out.mapped.length}字.ttf`);
  toast(`已下载 ${state.out.mapped.length} 字的子集字体`);
});

el.copyCssBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(state.cssText);
    toast('已复制 @font-face，记得把 ttf 放到同目录');
  } catch (e) {
    toast('复制失败，可手动选中下方代码', true);
  }
});

el.copyListBtn.addEventListener('click', async () => {
  if (!state.out) return;
  const text = state.out.mapped.map((cp) => `${String.fromCodePoint(cp)}\tU+${cp.toString(16).toUpperCase()}`).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast(`已复制 ${state.out.mapped.length} 个字符`);
  } catch (e) {
    toast('复制失败', true);
  }
});

src.loadLibraryList();
refreshStats();
