/**
 * 字体体检报告
 *
 * 拿一款字体，回答四个问题：收了什么、缺什么、画不画得出来、画得匀不匀。
 * 全部在本机算，20k 字形的字体大约 1–2 秒。
 */

import {
  loadLibrary, fillLibrary, findFont, fetchBuffer, makeFont, readUpload, pickFile,
  openLocalFontPicker, readLocalFont, toast, fmtNum, sizeText, esc, fmtOf,
  gb2312Chars, gb2312Symbols
} from './font-source.js';

const $ = (id) => document.getElementById(id);

const el = {
  libSelect: $('libSelect'), localBtn: $('localBtn'), fileBtn: $('fileBtn'),
  srcState: $('srcState'), dropZone: $('dropZone'),
  reportCard: $('reportCard'), reportFor: $('reportFor'),
  kvBase: $('kvBase'), coverList: $('coverList'),
  kvGlyph: $('kvGlyph'), blankSample: $('blankSample'), kvFace: $('kvFace'),
  kvName: $('kvName'), tableCount: $('tableCount'), tableList: $('tableList'),
  verdict: $('verdict'),
  stGlyphs: $('stGlyphs'), stCps: $('stCps'), stCjk: $('stCjk'),
  stBlank: $('stBlank'), stCover: $('stCover'), stSize: $('stSize'),
  copyReportBtn: $('copyReportBtn'), copyMissingBtn: $('copyMissingBtn'),
  missingCard: $('missingCard'), missingHint: $('missingHint'), missingBox: $('missingBox')
};

const state = { libData: null, report: null, text: '' };
const cache = { gb1: null, gb2: null, punct: null };

function set(key) {
  if (key === 'gb1') return cache.gb1 || (cache.gb1 = gb2312Chars(1));
  if (key === 'gb2') return cache.gb2 || (cache.gb2 = gb2312Chars(2));
  if (key === 'punct') return cache.punct || (cache.punct = gb2312Symbols());
  if (key === 'ascii') {
    const out = [];
    for (let c = 0x20; c <= 0x7e; c++) out.push(String.fromCharCode(c));
    return out;
  }
  return [];
}

function setSrc(cls, html) {
  el.srcState.className = 'src-state' + (cls ? ` ${cls}` : '');
  el.srcState.innerHTML = html;
}

function pick(names) {
  if (!names) return '';
  if (typeof names === 'string') return names;
  return names.zh || names.en || Object.values(names).find((v) => typeof v === 'string' && v) || '';
}

/* ---------- 分析 ---------- */

function analyze(font, buffer) {
  const cmap = font.tables.cmap.glyphIndexMap || {};
  const cps = Object.keys(cmap).map(Number);
  const upm = font.unitsPerEm || 1000;
  const asc = font.ascender || upm * 0.88;
  const desc = font.descender || -upm * 0.12;
  const has = new Set(cps);

  // 覆盖情况
  const sets = [
    { key: 'ascii', label: 'ASCII 可打印', chars: set('ascii') },
    { key: 'gb1', label: '常用汉字（GB2312 一级）', chars: set('gb1') },
    { key: 'gb2', label: '次常用汉字（二级）', chars: set('gb2') },
    { key: 'punct', label: '中文标点与符号', chars: set('punct') }
  ].map((s) => {
    const miss = [];
    for (const ch of s.chars) if (!has.has(ch.codePointAt(0))) miss.push(ch);
    return { ...s, total: s.chars.length, miss, cover: s.chars.length - miss.length };
  });

  // 空字形：有映射、没轮廓（空格类字符本来就是空的，不算）
  const isSpaceCp = (cp) => cp === 0x20 || cp === 0xa0 || cp === 0x3000
    || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x2028 || cp === 0x2029 || cp === 0xfeff;
  let blank = 0;
  const blankSample = [];
  for (const cp of cps) {
    const gid = cmap[cp];
    if (!gid) { blank++; continue; }
    const g = font.glyphs.get(gid);
    if (!g || !g.path || !g.path.commands.length) {
      if (isSpaceCp(cp)) continue;
      blank++;
      if (blankSample.length < 16 && cp > 0x20) blankSample.push(cp);
    }
  }

  // 字面一致性：抽 400 个汉字
  const cjk = cps.filter((cp) => cp >= 0x4e00 && cp <= 0x9fff);
  const stride = Math.max(1, Math.floor(cjk.length / 400));
  const sample = [];
  for (let i = 0; i < cjk.length && sample.length < 400; i += stride) sample.push(cjk[i]);

  const heights = [];
  const offsets = [];
  let outOfBox = 0;
  for (const cp of sample) {
    const g = font.glyphs.get(cmap[cp]);
    if (!g) continue;
    let bb;
    try { bb = g.getBoundingBox(); } catch (e) { continue; }
    const w = bb.x2 - bb.x1;
    const h = bb.y2 - bb.y1;
    if (h <= 0) continue;
    heights.push(h / upm);
    const adv = g.advanceWidth || upm;
    offsets.push(Math.abs((bb.x1 + bb.x2) / 2 - adv / 2) / upm);
    if (bb.x1 < -0.02 * upm || bb.x2 > adv + 0.02 * upm || bb.y2 > asc + 0.02 * upm || bb.y1 < desc - 0.02 * upm) outOfBox++;
  }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const stdev = (a) => {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
  };
  const hMean = mean(heights);
  const hCv = hMean ? stdev(heights) / hMean : 0;
  const offMean = mean(offsets);

  // name 表
  const nm = font.names || {};
  const ps = pick(nm.postScriptName);
  const famZh = (nm.fontFamily && nm.fontFamily.zh) || '';
  const famEn = (nm.fontFamily && nm.fontFamily.en) || '';
  const full = pick(nm.fullName);
  const ver = pick(nm.version) || (font.tables.head ? `rev ${font.tables.head.fontRevision}` : '');

  return {
    cps, upm, asc, desc, sets, blank, blankSample, cjk, hMean, hCv, offMean,
    outOfBox, sampleCount: heights.length,
    names: { ps, famZh, famEn, full, ver },
    tables: Object.keys(font.tables || {}),
    glyphCount: font.numGlyphs,
    bytes: buffer.byteLength,
    hasCjkData: cjk.length > 0
  };
}

/* ---------- 渲染 ---------- */

function render(font, r, label, meta, buffer) {
  el.reportCard.hidden = false;
  el.reportFor.textContent = `${label}${meta ? ` · ${meta}` : ''}`;

  const kv = (pairs) => pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

  el.kvBase.innerHTML = kv([
    ['家族名', esc(r.names.famZh || r.names.famEn || label || '—') + (r.names.famZh && r.names.famEn ? ` <span style="color:var(--text-mute)">/ ${esc(r.names.famEn)}</span>` : '')],
    ['全名', esc(r.names.full || '—')],
    ['PostScript 名', esc(r.names.ps || '—')],
    ['版本', esc(r.names.ver || '—')],
    ['unitsPerEm', `${fmtNum(r.upm)} <span style="color:var(--text-mute)">ascender ${fmtNum(r.asc)} / descender ${fmtNum(r.desc)}</span>`],
    ['字体格式', esc(fmtOf(buffer) || '—')]
  ]);

  el.coverList.innerHTML = r.sets.map((s) => {
    const pct = s.total ? s.cover / s.total : 0;
    // 三档：98% 以上算齐，60%~98% 缺得能接受，60% 以下基本用不了
    const cls = pct >= 0.98 ? '' : pct >= 0.6 ? ' is-warn' : ' is-bad';
    return `<div class="cover-row">
      <span>${s.label}</span>
      <div class="meter${cls}"><i style="width:${(pct * 100).toFixed(1)}%"></i></div>
      <span class="pct">${(pct * 100).toFixed(1)}% <span style="color:var(--text-mute)">${fmtNum(s.cover)}/${fmtNum(s.total)}</span></span>
    </div>`;
  }).join('');

  const blankPct = r.cps.length ? r.blank / r.cps.length : 0;
  el.kvGlyph.innerHTML = kv([
    ['有映射的码点', `${fmtNum(r.cps.length)} 个`],
    ['空字形', `${fmtNum(r.blank)} 个（${(blankPct * 100).toFixed(1)}%）`],
    ['有轮廓', `${fmtNum(r.cps.length - r.blank)} 个`]
  ]);
  el.blankSample.innerHTML = r.blankSample.length
    ? r.blankSample.map((cp) => `<span class="tag is-missing">${esc(String.fromCodePoint(cp))} U+${cp.toString(16).toUpperCase()}</span>`).join('')
    : '<span style="font-size:12px;color:var(--text-mute)">没有明显空字形，这套字画得挺全</span>';

  el.kvFace.innerHTML = kv([
    ['抽样汉字', `${fmtNum(r.sampleCount)} 个`],
    ['字面高度', `${(r.hMean * 100).toFixed(1)}% em ± ${(r.hCv * 100).toFixed(1)}%`],
    ['重心横向偏移', `${(r.offMean * 100).toFixed(2)}% em`],
    ['越出边界', `${fmtNum(r.outOfBox)} 个（${r.sampleCount ? (r.outOfBox / r.sampleCount * 100).toFixed(1) : '0'}%）`]
  ]);

  el.kvName.innerHTML = kv([
    ['中文名', r.names.famZh ? esc(r.names.famZh) : '<span style="color:#b45309">没有中文名（系统字体列表里会显示英文）</span>'],
    ['英文名', esc(r.names.famEn || '—')],
    ['PS 名', r.names.ps ? esc(r.names.ps) + (/\s/.test(r.names.ps) ? ' <span style="color:#b45309">含空格，部分系统会装不上</span>' : '') : '—']
  ]);

  el.tableCount.textContent = `${r.tables.length} 张表`;
  el.tableList.innerHTML = r.tables.map((t) => `<span class="tag">${esc(t)}</span>`).join('');

  el.stGlyphs.textContent = fmtNum(r.glyphCount);
  el.stCps.textContent = fmtNum(r.cps.length);
  el.stCjk.textContent = fmtNum(r.cjk.length);
  el.stBlank.textContent = fmtNum(r.blank);
  el.stCover.textContent = `${(r.sets[1].total ? r.sets[1].cover / r.sets[1].total * 100 : 0).toFixed(0)}%`;
  el.stSize.textContent = sizeText(r.bytes);

  const lines = [];
  const gb1 = r.sets[1];
  const pct1 = gb1.total ? gb1.cover / gb1.total : 0;
  if (pct1 >= 0.98) lines.push(`常用 3500 字基本收全（${fmtNum(gb1.cover)}/${fmtNum(gb1.total)}），正文直接排版没问题。`);
  else if (pct1 >= 0.85) lines.push(`常用 3500 字收了 ${(pct1 * 100).toFixed(0)}%，日常文案够用，生僻一点会掉字。`);
  else lines.push(`常用 3500 字只收了 ${(pct1 * 100).toFixed(0)}%，当正文用会大面积回退系统字体。`);

  if (blankPct > 0.25) lines.push(`空字形占 ${(blankPct * 100).toFixed(0)}%，说明 cmap 是「虚标覆盖」，实际能用的字少得多。`);
  else if (blankPct > 0.05) lines.push(`空字形 ${(blankPct * 100).toFixed(1)}%，个别字是占位。`);

  if (r.hCv > 0.14) lines.push(`字面高度波动 ${(r.hCv * 100).toFixed(0)}%，同一行里会出现大小不一。`);
  if (r.offMean > 0.03) lines.push(`重心平均偏 ${(r.offMean * 100).toFixed(1)}% em，排版用会显得字不居中。`);
  if (r.outOfBox > r.sampleCount * 0.03) lines.push(`${r.outOfBox} 个字越出字身框，行间容易碰字。`);
  if (lines.length === 1) lines.push('字面大小和重心都比较整齐，没有越界字形。');

  el.verdict.textContent = lines.join(' ');
  el.verdict.className = 'verdict ' + (pct1 >= 0.98 && blankPct < 0.05 ? 'is-ok' : pct1 < 0.7 ? 'is-warn' : '');

  // 缺字清单
  const missing = gb1.miss;
  el.missingCard.hidden = !missing.length;
  if (missing.length) {
    el.missingHint.textContent = `${fmtNum(missing.length)} 个常用字没有映射`;
    el.missingBox.innerHTML = `<b>${fmtNum(missing.length)} 个常用字缺失</b>` +
      `<span class="chars">${esc(missing.slice(0, 600).join(''))}${missing.length > 600 ? ' …' : ''}</span>`;
  }

  state.report = { r, label, meta };
  state.text = buildText(r, label, meta);
  el.copyReportBtn.disabled = false;
  el.copyMissingBtn.disabled = !missing.length;
}

function buildText(r, label, meta) {
  const pct = (a, b) => `${((a / b) * 100).toFixed(1)}%（${a}/${b}）`;
  const lines = [
    `字体体检报告：${label}${meta ? `（${meta}）` : ''}`,
    `家族名：${r.names.famZh || r.names.famEn || '—'} / ${r.names.ps || '—'}`,
    `字形总数：${r.glyphCount}，cmap 码点：${r.cps.length}，汉字：${r.cjk.length}`,
    `空字形：${r.blank}（${((r.blank / r.cps.length) * 100).toFixed(1)}%）`,
    `覆盖：ASCII ${pct(r.sets[0].cover, r.sets[0].total)}；常用汉字 ${pct(r.sets[1].cover, r.sets[1].total)}；次常用 ${pct(r.sets[2].cover, r.sets[2].total)}；标点 ${pct(r.sets[3].cover, r.sets[3].total)}`,
    `字面：高度 ${(r.hMean * 100).toFixed(1)}% em，波动 ${(r.hCv * 100).toFixed(1)}%；重心偏移 ${(r.offMean * 100).toFixed(2)}%；越界 ${r.outOfBox}/${r.sampleCount}`,
    `缺失常用字（${r.sets[1].miss.length}）：${r.sets[1].miss.slice(0, 800).join('')}`
  ];
  return lines.join('\n');
}

/* ---------- 载入 ---------- */

async function handleFont(f, label, meta, buffer) {
  setSrc('', '正在分析…');
  await new Promise((r) => setTimeout(r, 16));
  try {
    const r = analyze(f, buffer);
    render(f, r, label, meta, buffer);
    setSrc('is-done', `<span class="name">${esc(label)}</span><span>· ${esc(meta || '')}</span>`);
  } catch (err) {
    setSrc('is-error', `分析失败：${esc(err.message)}`);
    toast(`分析失败：${err.message}`, true);
  }
}

function loadLibraryList() {
  loadLibrary().then((data) => {
    state.libData = data;
    fillLibrary(el.libSelect, data);
    let want = '';
    try { want = localStorage.getItem('fontviewer:last-font') || ''; } catch (e) { /* ignore */ }
    const entry = want ? findFont(data, want) : null;
    if (entry) { el.libSelect.value = entry.path; loadBuiltin(entry); }
  }).catch(() => { el.libSelect.hidden = true; });
}

async function loadBuiltin(entry) {
  setSrc('', `正在下载「${esc(entry.name)}」… <span data-progress>0%</span>`);
  const bar = el.srcState.querySelector('[data-progress]');
  try {
    const buffer = await fetchBuffer(entry.path, (p) => { if (bar) bar.textContent = `${Math.round(p * 100)}%`; });
    const f = await makeFont(buffer, entry.name, `${entry.file || entry.name} · ${sizeText(buffer.byteLength)}`);
    await handleFont(f.font, entry.name, f.sub, f.buffer);
    try { localStorage.setItem('fontviewer:last-font', entry.path); } catch (e) { /* ignore */ }
  } catch (err) {
    setSrc('is-error', `加载失败：${esc(err.message)}`);
  }
}

async function useFile(file) {
  if (!file) return;
  setSrc('', `正在解析「${esc(file.name)}」…`);
  try {
    const f = await readUpload(file);
    await handleFont(f.font, f.label, f.sub, f.buffer);
  } catch (err) {
    setSrc('is-error', `解析失败：${esc(err.message)}`);
  }
}

/* ---------- 事件 ---------- */

el.libSelect.addEventListener('change', () => {
  const entry = findFont(state.libData, el.libSelect.value);
  if (entry) loadBuiltin(entry);
});

el.localBtn.addEventListener('click', async () => {
  const f = await openLocalFontPicker();
  if (!f) return;
  setSrc('', `正在解析「${esc(f._zh || f.family)}」…`);
  try {
    const res = await readLocalFont(f);
    await handleFont(res.font, res.label, res.sub, res.buffer);
  } catch (err) {
    setSrc('is-error', `解析失败：${esc(err.message)}`);
  }
});

el.fileBtn.addEventListener('click', async () => { await useFile(await pickFile()); });
el.dropZone.addEventListener('click', async () => { await useFile(await pickFile()); });

['dragenter', 'dragover'].forEach((t) => el.dropZone.addEventListener(t, (e) => {
  e.preventDefault();
  el.dropZone.classList.add('is-over');
}));
['dragleave', 'drop'].forEach((t) => el.dropZone.addEventListener(t, (e) => {
  e.preventDefault();
  el.dropZone.classList.remove('is-over');
}));
el.dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) useFile(file);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  if (el.dropZone.contains(e.target)) return;
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) useFile(file);
});

el.copyReportBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(state.text);
    toast('报告已复制');
  } catch (e) { toast('复制失败', true); }
});

el.copyMissingBtn.addEventListener('click', async () => {
  if (!state.report) return;
  try {
    await navigator.clipboard.writeText(state.report.r.sets[1].miss.join(''));
    toast(`已复制 ${state.report.r.sets[1].miss.length} 个缺失常用字`);
  } catch (e) { toast('复制失败', true); }
});

loadLibraryList();
