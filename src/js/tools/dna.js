/**
 * 字体 DNA 识别
 *
 * 思路很直白：给每款字体算一串「骨架指纹」——48 个样字，每个字光栅成 32×32 再降采样成
 * 16×16 的去均值向量。同一个字在两款字体上做余弦，取平均就是这两款字体的相似度。
 *
 * 因为比对的是同一个字，字号、字面大小、imf 这些外面包着的东西都被 32×32 的归一化吃掉了，
 * 剩下的就是骨架：横竖长短、撇捺角度、封闭区的位置。这也是为什么雅黑与黑体能到 0.87、
 * 楷体与黑体只有 0.34——档位分得开，才敢当「认字体」用。
 */

import {
  loadLibrary, fetchBuffer, makeFont, readUpload, readLocalFont,
  openLocalFontPicker, sizeText, esc, toast
} from './font-source.js';
import { fontDNA, dnaScore, dnaVerdict, SAMPLE_CHARS } from '../core/font-profile.js';
import { SITE_ROOT } from '../core/paths.js';
import { $ } from '../core/dom.js';

const state = {
  target: null,        // { font, label, sub }
  targetDNA: null,
  lib: new Map(),      // file -> { name, cat, size, dna, ink }
  checked: new Set(),
  meta: [],
  busy: false,
  token: 0
};

const el = {
  fileInput: $('fileInput'),
  fileBtn: $('fileBtn'),
  localBtn: $('localBtn'),
  srcState: $('srcState'),
  drop: $('dropZone'),
  search: $('libSearch'),
  libList: $('libList'),
  libHint: $('libHint'),
  libNote: $('libNote'),
  pickAll: $('pickAll'),
  pickNone: $('pickNone'),
  pickSmall: $('pickSmall'),
  addLocal: $('addLocal'),
  runBtn: $('runBtn'),
  runHint: $('runHint'),
  resultCard: $('resultCard'),
  resultHint: $('resultHint'),
  rankList: $('rankList'),
  stSamples: $('stSamples'),
  stReady: $('stReady'),
  stBest: $('stBest'),
  verdict: $('verdict')
};

/* ---------- 目标字体 ---------- */

function setTarget(res) {
  state.target = res;
  state.targetDNA = null;
  el.srcState.classList.remove('is-error');
  el.srcState.classList.add('is-done');
  el.srcState.innerHTML = `<span class="name">${esc(res.label)}</span> <span class="hint">${esc(res.sub || '')}</span>`;
  fingerprintTarget();
}

function fingerprintTarget() {
  if (!state.target) return;
  const t0 = performance.now();
  const dna = fontDNA(state.target.font, { chars: SAMPLE_CHARS });
  const ms = Math.round(performance.now() - t0);
  state.targetDNA = dna;
  el.stSamples.textContent = String(dna.keys.length);
  el.runHint.textContent = dna.keys.length < 8
    ? `只认出 ${dna.keys.length} 个样字，没法比对（字体里得有中文常用字）`
    : `指纹算好了：${dna.keys.length} 个样字，${ms} ms`;
  syncRun();
}

async function takeFile(file) {
  try {
    if (!file) return;
    setTarget(await readUpload(file));
  } catch (e) {
    el.srcState.classList.remove('is-done');
    el.srcState.classList.add('is-error');
    el.srcState.textContent = e.message;
  }
}

async function takeLocal() {
  try {
    const f = await openLocalFontPicker();
    if (f) setTarget(await readLocalFont(f));
  } catch (e) {
    el.srcState.classList.remove('is-done');
    el.srcState.classList.add('is-error');
    el.srcState.textContent = e.message;
  }
}

/* ---------- 字体库 ---------- */

/** 加载一款库内字体：先走 CDN，失败退回站内 fonts/（本地开发时用得上） */
async function loadLibraryFont(entry, onProgress) {
  const urls = [entry.path, `${SITE_ROOT}fonts/${encodeURI(entry.file)}`];
  let lastErr = null;
  for (const url of urls) {
    try {
      const buf = await fetchBuffer(url, onProgress);
      const res = await makeFont(buf, entry.name, sizeText(buf.byteLength));
      return res;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('下载失败');
}

function renderLib() {
  const q = el.search.value.trim().toLowerCase();
  const rows = state.meta.filter((f) => !q || `${f.name} ${f.file}`.toLowerCase().includes(q));
  if (!rows.length) {
    el.libList.innerHTML = '<div class="dna-lib-empty">没有匹配的字体</div>';
    return;
  }
  el.libList.innerHTML = rows.map((f) => {
    const ready = state.lib.has(f.file);
    const on = state.checked.has(f.file);
    return `<label class="dna-item${on ? ' is-on' : ''}" data-file="${esc(f.file)}">
      <input type="checkbox" ${on ? 'checked' : ''}>
      <span class="dna-item-name">${esc(f.name)}</span>
      <span class="dna-item-meta">${esc(catLabel(f.cat))} · ${sizeText(f.size)}${ready ? ' · <b>已解析</b>' : ''}</span>
    </label>`;
  }).join('');
  el.libHint.textContent = `共 ${state.meta.length} 款，已勾 ${state.checked.size} 款`;
  const total = [...state.checked].reduce((s, file) => {
    const m = state.meta.find((f) => f.file === file);
    return s + (m ? (m.size || 0) : 0);
  }, 0);
  el.libNote.textContent = state.checked.size
    ? `勾选的字体合计 ${sizeText(total)}，首次比对要下载并解析，之后本页内会复用`
    : '还没勾任何字体。勾一款和你的字体重名的，比对才有意义';
  el.stReady.textContent = String(state.lib.size);
  syncRun();
}

let catMap = {};
function catLabel(key) {
  if (key === 'local') return '本机字体';
  return catMap[key] || key || '';
}

async function initLibrary() {
  try {
    const data = await loadLibrary();
    catMap = Object.fromEntries((data.categories || []).map((c) => [c.key, c.label]));
    state.meta = (data.fonts || []).slice().sort((a, b) => (a.size || 0) - (b.size || 0));
    renderLib();
  } catch (e) {
    el.libList.innerHTML = `<div class="dna-lib-empty">字体库清单读不到：${esc(e.message)}</div>`;
  }
}

/* ---------- 比对 ---------- */

function syncRun() {
  const ok = !!state.targetDNA && state.targetDNA.keys.length >= 8 && state.checked.size > 0 && !state.busy;
  el.runBtn.disabled = !ok;
  el.runBtn.textContent = state.busy ? '比对中…' : '开始比对';
}

async function run() {
  if (state.busy || !state.targetDNA) return;
  const token = ++state.token;
  state.busy = true;
  syncRun();
  el.resultCard.hidden = true;

  const files = [...state.checked];
  let done = 0;
  const results = [];

  for (const file of files) {
    if (token !== state.token) break;
    const entry = state.meta.find((f) => f.file === file);
    const name = entry ? entry.name : file;
    let item = state.lib.get(file);
    if (!item) {
      el.runHint.textContent = `(${done + 1}/${files.length}) 正在读 ${name}`;
      try {
        const res = await loadLibraryFont(entry, (p) => {
          el.runHint.textContent = `(${done + 1}/${files.length}) 下载 ${name} ${Math.round(p * 100)}%`;
        });
        if (token !== state.token) return;
        el.runHint.textContent = `(${done + 1}/${files.length}) 正在算 ${name} 的指纹`;
        await new Promise((r) => setTimeout(r, 0));
        const dna = fontDNA(res.font, { chars: SAMPLE_CHARS });
        item = { name, cat: entry.cat, size: entry.size, dna };
        state.lib.set(file, item);
      } catch (e) {
        results.push({ name, file, error: e.message });
        done++;
        continue;
      }
    }
    const cmp = dnaScore(state.targetDNA, item.dna);
    results.push({
      name, file, size: item.size, cat: item.cat,
      score: cmp.score, used: cmp.used, worst: cmp.worst,
      inkT: meanInk(state.targetDNA), inkL: meanInk(item.dna)
    });
    done++;
    el.runHint.textContent = `(${done}/${files.length}) 已比对 ${name}`;
    el.stReady.textContent = String(state.lib.size);
  }

  if (token !== state.token) return;
  state.busy = false;
  syncRun();
  renderResults(results);
}

function meanInk(dna) {
  if (!dna.ink || !dna.ink.length) return 0;
  let s = 0;
  for (let i = 0; i < dna.ink.length; i++) s += dna.ink[i];
  return s / dna.ink.length;
}

function renderResults(results) {
  const ok = results.filter((r) => !r.error);
  ok.sort((a, b) => b.score - a.score);
  el.resultCard.hidden = false;
  el.resultHint.textContent = `${ok.length} 款参与，${results.length - ok.length} 款读失败`;

  if (!ok.length) {
    el.rankList.innerHTML = '<div class="dna-lib-empty">没比出结果，检查一下勾选的字体是否读到了</div>';
    return;
  }

  const best = ok[0];
  const v = dnaVerdict(best.score);
  el.stBest.textContent = best.score.toFixed(3);
  el.verdict.hidden = false;
  el.verdict.className = `verdict ${best.score >= 0.86 ? 'is-ok' : best.score >= 0.5 ? 'is-warn' : ''}`;
  el.verdict.innerHTML = `<b>${esc(best.name)}</b> · ${esc(v.tag)}<br><span class="hint">${esc(v.note)}</span>`;

  el.rankList.innerHTML = ok.map((r, i) => {
    const inkDiff = Math.abs(r.inkT - r.inkL);
    const tag = dnaVerdict(r.score).tag;
    const worst = (r.worst || []).map((w) => `${esc(w.char)} ${w.score.toFixed(2)}`).join(' · ');
    return `<div class="rank-row">
      <div class="rank-head">
        <span class="rank-no">${i + 1}</span>
        <span class="rank-name">${esc(r.name)}</span>
        <span class="rank-score">${r.score.toFixed(3)}</span>
      </div>
      <div class="meter${r.score >= 0.86 ? '' : r.score >= 0.5 ? ' is-warn' : ' is-bad'}"><i style="width:${Math.max(2, Math.round(r.score * 100))}%"></i></div>
      <div class="rank-tag">${esc(tag)} · 共用 ${r.used} 字 · 墨量差 ${(inkDiff * 100).toFixed(1)}%</div>
      ${worst ? `<div class="rank-diff">差异最大：${worst}</div>` : ''}
    </div>`;
  }).join('');

  const fail = results.filter((r) => r.error);
  if (fail.length) {
    el.rankList.insertAdjacentHTML('beforeend',
      `<div class="hint-line">读失败 ${fail.length} 款：${fail.map((f) => `${esc(f.name)}（${esc(f.error)}）`).join('、')}</div>`);
  }
}

/* ---------- 事件 ---------- */

el.fileBtn.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', () => {
  const f = el.fileInput.files && el.fileInput.files[0];
  el.fileInput.value = '';
  if (f) takeFile(f);
});
el.localBtn.addEventListener('click', takeLocal);
el.drop.addEventListener('click', () => el.fileInput.click());
el.drop.addEventListener('dragover', (e) => { e.preventDefault(); el.drop.classList.add('is-over'); });
el.drop.addEventListener('dragleave', () => el.drop.classList.remove('is-over'));
el.drop.addEventListener('drop', async (e) => {
  e.preventDefault();
  el.drop.classList.remove('is-over');
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) takeFile(file);
});

el.search.addEventListener('input', renderLib);

el.libList.addEventListener('change', (e) => {
  const item = e.target.closest('.dna-item');
  if (!item) return;
  const file = item.dataset.file;
  if (e.target.checked) state.checked.add(file); else state.checked.delete(file);
  item.classList.toggle('is-on', e.target.checked);
  renderLib();
});

el.pickAll.addEventListener('click', () => {
  state.meta.forEach((f) => state.checked.add(f.file));
  renderLib();
});
el.pickNone.addEventListener('click', () => {
  state.checked.clear();
  renderLib();
});
el.pickSmall.addEventListener('click', () => {
  state.checked.clear();
  state.meta.slice(0, 8).forEach((f) => state.checked.add(f.file));
  renderLib();
});
el.addLocal.addEventListener('click', async () => {
  try {
    const f = await openLocalFontPicker();
    if (!f) return;
    const res = await readLocalFont(f);
    const key = `local:${res.label}`;
    const dna = fontDNA(res.font, { chars: SAMPLE_CHARS });
    state.lib.set(key, { name: res.label, cat: 'local', size: null, dna });
    state.meta.unshift({ file: key, name: res.label, cat: 'local', size: 0, path: '' });
    state.checked.add(key);
    toast(`已加入比对库：${res.label}`);
    renderLib();
  } catch (e) {
    el.libNote.textContent = e.message;
  }
});

el.runBtn.addEventListener('click', run);

initLibrary();