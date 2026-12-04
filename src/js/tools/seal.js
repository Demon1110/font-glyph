/**
 * 篆刻印稿生成器
 *
 * 输入两三个字 → 在篆书字库里把每个字的异体都找出来 → 选一种写法 → 排成白文 / 朱文印面
 * → 导出 PNG（600dpi）或 SVG（路径可直接进 AI / Inkscape）。
 *
 * 印面顺序按传统：从右到左、从上到下。
 */

import {
  loadLibrary, fillLibrary, findFont, fetchBuffer, makeFont, openLocalFontPicker, readLocalFont,
  toast, esc, fmtNum, download, safeName
} from './font-source.js';

const $ = (id) => document.getElementById(id);

const el = {
  text: $('sealText'), textState: $('textState'),
  libSelect: $('libSelect'), localBtn: $('localBtn'), srcState: $('srcState'), fontHint: $('fontHint'),
  variantCard: $('variantCard'), variants: $('variants'),
  styleChips: $('styleChips'), layoutChips: $('layoutChips'), dirChips: $('dirChips'),
  borderRange: $('borderRange'), borderVal: $('borderVal'),
  padRange: $('padRange'), padVal: $('padVal'),
  sizeRange: $('sizeRange'), sizeVal: $('sizeVal'),
  inkColor: $('inkColor'),
  canvas: $('sealCanvas'), pngBtn: $('pngBtn'), svgBtn: $('svgBtn'), stageHint: $('stageHint')
};

const DPI = 600;

const state = {
  font: null, buffer: null, label: '', libData: null,
  text: '听雨斋', style: 'bai', layout: 'auto', dir: 'normal',
  border: 0.06, pad: 0.07, size: 30, ink: '#9e2b25',
  variantIndex: null,   // 基名 -> gid[]
  picks: new Map()      // cp -> gid
};

/* ---------- 字形与变体 ---------- */

const BASE_RE = /\.(v\d+|alt\d*|var\d*|sc|tc|ss\d+)$/i;

function baseName(name) {
  let base = name || '';
  for (let i = 0; i < 3; i++) {
    const next = base.replace(BASE_RE, '');
    if (next === base) break;
    base = next;
  }
  return base;
}

function buildVariantIndex(font) {
  const map = new Map();
  const n = font.numGlyphs;
  for (let i = 0; i < n; i++) {
    const g = font.glyphs.get(i);
    if (!g) continue;
    if (i > 0 && (!g.path || !g.path.commands.length)) continue;  // 空字形不进候选
    const base = baseName(g.name || `gid${i}`);
    let arr = map.get(base);
    if (!arr) map.set(base, (arr = []));
    if (i > 0) arr.push(i);
  }
  return map;
}

function hasInk(gid) {
  const g = state.font && state.font.glyphs.get(gid);
  return !!(g && g.path && g.path.commands.length);
}

function variantsOf(cp) {
  const cmap = state.font.tables.cmap.glyphIndexMap;
  const gid = cmap[cp];
  if (gid === undefined) return [];
  const g = state.font.glyphs.get(gid);
  const key = baseName((g && g.name) || '');
  const arr = (state.variantIndex.get(key) || []).filter(hasInk);
  if (arr.length) return arr;
  return hasInk(gid) ? [gid] : [];
}

/* ---------- 文案 ---------- */

function currentChars() {
  return [...new Set([...state.text].filter((c) => c.trim()))].slice(0, 6);
}

function refreshText() {
  const chars = currentChars();
  if (!state.font) return;
  // 有映射但没轮廓的字印不出来，一样算缺
  const miss = chars.filter((c) => variantsOf(c.codePointAt(0)).length === 0);

  el.textState.className = 'src-state' + (miss.length ? ' is-error' : ' is-done');
  el.textState.textContent = miss.length
    ? `这套字库缺：${miss.join(' ')}（只有 ${chars.length - miss.length}/${chars.length} 字可用）· 篆书字库多收繁体，可试试「長樂」「聽雨」`
    : `${chars.length} 个字都能在这套字库里找到`;

  // 保留已选写法，新增的字给默认写法
  const next = new Map();
  for (const c of chars) {
    const cp = c.codePointAt(0);
    const list = variantsOf(cp);
    if (!list.length) continue;
    const prev = state.picks.get(cp);
    next.set(cp, list.includes(prev) ? prev : list[0]);
  }
  state.picks = next;
  renderVariants();
  render();
}

/** 换字体后如果默认文案有缺字，退到一组常见的吉语里挑一句都有的 */
function pickDefaultText() {
  const cands = ['長樂', '未央', '聽雨', '清風', '明月', '平安', '大吉', '如意', '聽雨齋'];
  const cmap = state.font.tables.cmap.glyphIndexMap;
  const ok = (s) => [...s].every((c) => variantsOf(c.codePointAt(0)).length > 0 && cmap[c.codePointAt(0)] !== undefined);
  const hit = cands.find(ok);
  if (hit) {
    state.text = hit;
    el.text.value = hit;
  }
}

/* ---------- 变体面板 ---------- */

function drawThumb(canvas, gid) {
  const dpr = window.devicePixelRatio || 1;
  const size = 40;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const g = state.font.glyphs.get(gid);
  if (!g) return;
  let bb;
  try { bb = g.getBoundingBox(); } catch (e) { return; }
  const w = Math.max(1, bb.x2 - bb.x1);
  const h = Math.max(1, bb.y2 - bb.y1);
  const s = (size * 0.9) / Math.max(w, h);
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.scale(s, -s);
  ctx.translate(-(bb.x1 + bb.x2) / 2, -(bb.y1 + bb.y2) / 2);
  ctx.beginPath();
  tracePath(ctx, g.path);
  ctx.fillStyle = '#1b1f27';
  ctx.fill('nonzero');
  ctx.restore();
}

function renderVariants() {
  const chars = [...state.picks.keys()];
  if (!chars.length) {
    el.variantCard.hidden = true;
    return;
  }
  el.variantCard.hidden = false;
  el.variants.innerHTML = '';
  for (const cp of chars) {
    const list = variantsOf(cp);
    const row = document.createElement('div');
    row.className = 'char-variant-row';

    const ch = document.createElement('div');
    ch.className = 'ch';
    ch.textContent = String.fromCodePoint(cp);
    row.appendChild(ch);

    const box = document.createElement('div');
    box.className = 'vars';
    list.slice(0, 14).forEach((gid) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'var-thumb' + (state.picks.get(cp) === gid ? ' is-active' : '');
      btn.title = `写法 ${list.indexOf(gid) + 1}/${list.length}`;
      const cv = document.createElement('canvas');
      btn.appendChild(cv);
      btn.addEventListener('click', () => {
        state.picks.set(cp, gid);
        box.querySelectorAll('.var-thumb').forEach((b) => b.classList.toggle('is-active', b === btn));
        render();
      });
      box.appendChild(btn);
      drawThumb(cv, gid);
    });
    if (list.length > 14) {
      const more = document.createElement('span');
      more.className = 'hint';
      more.style.fontSize = '12px';
      more.style.color = 'var(--text-mute)';
      more.textContent = `+${list.length - 14} 种`;
      box.appendChild(more);
    }
    row.appendChild(box);
    el.variants.appendChild(row);
  }
}

/* ---------- 印面排版 ---------- */

function planGrid(n, mode) {
  let cols = 1, rows = n;
  if (mode === 'auto') {
    if (n <= 1) { cols = 1; rows = 1; }
    else if (n === 2) { cols = 1; rows = 2; }
    else if (n === 3) { cols = 2; rows = 2; }
    else if (n === 4) { cols = 2; rows = 2; }
    else { cols = 2; rows = Math.ceil(n / 2); }
  } else if (mode === 'col') {
    cols = 1; rows = n;
  } else if (mode === 'row') {
    cols = n; rows = 1;
  } else if (mode === 'tian') {
    // 不到 4 字时田字格会留半张空白，自动退回正常排布
    if (n < 4) return planGrid(n, 'auto');
    cols = 2; rows = 2;
  }
  // 传统顺序：列从右往左，行从上往下
  const cells = [];
  for (let i = 0; i < n; i++) {
    const colFromRight = rows === 1 ? i : Math.floor(i / rows);
    const row = rows === 1 ? 0 : i % rows;
    cells.push({ colFromRight, row });
  }
  return { cols, rows, cells };
}

function tracePath(ctx, path) {
  for (const c of path.commands) {
    if (c.type === 'M') ctx.moveTo(c.x, c.y);
    else if (c.type === 'L') ctx.lineTo(c.x, c.y);
    else if (c.type === 'Q') ctx.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
    else if (c.type === 'C') ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.type === 'Z') ctx.closePath();
  }
}

function fmt(n) {
  return Math.round(n * 100) / 100;
}

function render() {
  const chars = [...state.picks.keys()];
  const canvas = el.canvas;
  const side = Math.round((state.size / 25.4) * DPI);   // 30mm ≈ 709px
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext('2d');
  const zhu = state.style === 'zhu';
  const ink = state.ink;

  ctx.clearRect(0, 0, side, side);
  if (zhu) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, side, side);
  } else {
    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, side, side);
  }

  // 边栏：朱文是实心红框，白文靠红底自然成形
  if (zhu && state.border > 0) {
    const bw = Math.max(1, side * state.border);
    ctx.strokeStyle = ink;
    ctx.lineWidth = bw;
    ctx.strokeRect(bw / 2, bw / 2, side - bw, side - bw);
  }

  if (!chars.length || !state.font) {
    el.stageHint.textContent = '输入两个字开始看效果';
    return;
  }

  // 田字格排不满 4 字时把选中态退回「自动排布」，免得 chip 亮着却按别的排法出图
  if (state.layout === 'tian' && chars.length < 4) {
    state.layout = 'auto';
    el.layoutChips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('is-active', c.dataset.layout === 'auto'));
  }

  const plan = planGrid(chars.length, state.layout);
  const inset = side * (state.pad + (zhu ? state.border : state.border * 0.4));
  const inner = side - inset * 2;
  const gap = inner * 0.04;
  const cellW = (inner - gap * (plan.cols - 1)) / plan.cols;
  const cellH = (inner - gap * (plan.rows - 1)) / plan.rows;

  const mirror = state.dir === 'mirror';
  if (mirror) {
    ctx.save();
    ctx.translate(side, 0);
    ctx.scale(-1, 1);
  }

  chars.forEach((cp, i) => {
    const cell = plan.cells[i];
    if (!cell) return;
    const gid = state.picks.get(cp);
    const g = state.font.glyphs.get(gid);
    if (!g) return;

    let bb;
    try { bb = g.getBoundingBox(); } catch (e) { return; }
    const w = Math.max(1, bb.x2 - bb.x1);
    const h = Math.max(1, bb.y2 - bb.y1);

    const colX = side - inset - (cell.colFromRight + 0.5) * cellW - cell.colFromRight * gap;
    const rowY = inset + (cell.row + 0.5) * cellH + cell.row * gap;
    const s = Math.min(cellW, cellH) * 0.9 / Math.max(w, h);

    ctx.save();
    ctx.translate(colX, rowY);
    ctx.scale(s, -s);
    ctx.translate(-(bb.x1 + bb.x2) / 2, -(bb.y1 + bb.y2) / 2);
    ctx.beginPath();
    tracePath(ctx, g.path);
    ctx.fillStyle = zhu ? ink : '#ffffff';
    ctx.fill('nonzero');
    ctx.restore();
  });

  if (mirror) ctx.restore();

  el.stageHint.textContent =
    `${plan.cols} 列 × ${plan.rows} 行 · ${state.size}mm · ${side}×${side}px（${DPI}dpi）· ` +
    (zhu ? '朱文' : '白文') + (mirror ? ' · 镜像反字' : '');
  updateSvgCache(chars, plan, side, inset, cellW, cellH, gap);
}

/* ---------- SVG ---------- */

let svgCache = '';

function updateSvgCache(chars, plan, side, inset, cellW, cellH, gap) {
  const zhu = state.style === 'zhu';
  const ink = state.ink;
  const parts = [];
  parts.push(`<rect width="${side}" height="${side}" fill="${zhu ? '#ffffff' : ink}"/>`);
  if (zhu && state.border > 0) {
    const bw = Math.max(1, side * state.border);
    parts.push(`<rect x="${fmt(bw / 2)}" y="${fmt(bw / 2)}" width="${fmt(side - bw)}" height="${fmt(side - bw)}" fill="none" stroke="${ink}" stroke-width="${fmt(bw)}"/>`);
  }
  const glyphParts = [];
  chars.forEach((cp, i) => {
    const cell = plan.cells[i];
    if (!cell) return;
    const g = state.font.glyphs.get(state.picks.get(cp));
    if (!g) return;
    let bb;
    try { bb = g.getBoundingBox(); } catch (e) { return; }
    const w = Math.max(1, bb.x2 - bb.x1);
    const h = Math.max(1, bb.y2 - bb.y1);
    const colX = side - inset - (cell.colFromRight + 0.5) * cellW - cell.colFromRight * gap;
    const rowY = inset + (cell.row + 0.5) * cellH + cell.row * gap;
    const s = Math.min(cellW, cellH) * 0.9 / Math.max(w, h);
    const d = g.path.toPathData(2);
    if (!d) return;
    glyphParts.push(
      `<g transform="translate(${fmt(colX)} ${fmt(rowY)}) scale(${fmt(s)} ${fmt(-s)}) ` +
      `translate(${fmt(-(bb.x1 + bb.x2) / 2)} ${fmt(-(bb.y1 + bb.y2) / 2)})">` +
      `<path d="${d}" fill="${zhu ? ink : '#ffffff'}" fill-rule="nonzero"/></g>`
    );
  });
  // 镜像只翻字，底与边栏本身对称
  if (glyphParts.length) {
    parts.push(state.dir === 'mirror'
      ? `<g transform="translate(${side} 0) scale(-1 1)">${glyphParts.join('')}</g>`
      : glyphParts.join(''));
  }
  svgCache =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}">` +
    parts.join('') + '</svg>';
}

/* ---------- 载入字体 ---------- */

function setSrc(cls, html) {
  el.srcState.className = 'src-state' + (cls ? ` ${cls}` : '');
  el.srcState.innerHTML = html;
}

function applyFont(f) {
  state.font = f.font;
  state.buffer = f.buffer;
  state.label = f.label;
  state.variantIndex = buildVariantIndex(f.font);
  state.picks = new Map();
  setSrc('is-done', `<span class="name">${esc(f.label)}</span><span>· ${esc(f.sub || '')}</span>`);
  // 这款字库可能没有当前文案里的某个字，退到一句它有的
  if ([...currentChars()].some((c) => variantsOf(c.codePointAt(0)).length === 0)) pickDefaultText();
  el.text.dispatchEvent(new Event('input'));
}

async function loadBuiltin(entry) {
  setSrc('', `正在下载「${esc(entry.name)}」… <span data-progress>0%</span>`);
  const bar = el.srcState.querySelector('[data-progress]');
  try {
    const buffer = await fetchBuffer(entry.path, (p) => { if (bar) bar.textContent = `${Math.round(p * 100)}%`; });
    const f = await makeFont(buffer, entry.name, `${entry.file || entry.name}`);
    applyFont(f);
    try { localStorage.setItem('seal:last-font', entry.path); } catch (e) { /* ignore */ }
  } catch (err) {
    setSrc('is-error', `加载失败：${esc(err.message)}`);
  }
}

function loadLibraryList() {
  loadLibrary().then((data) => {
    state.libData = data;
    // 印稿优先篆书，其次金石甲骨
    const n = fillLibrary(el.libSelect, data, (f) => f.cat === 'zhuanshu' || f.cat === 'jiagu');
    el.fontHint.textContent = `${n} 款篆书 / 金石字库可选`;
    if (!n) { el.libSelect.hidden = true; return; }
    let want = '';
    try { want = localStorage.getItem('seal:last-font') || ''; } catch (e) { /* ignore */ }
    const entry = (want && findFont(data, want))
      || data.fonts.filter((f) => f.cat === 'zhuanshu' || f.cat === 'jiagu').sort((a, b) => a.size - b.size)[0];
    if (entry) {
      el.libSelect.value = entry.path;
      loadBuiltin(entry);
    }
  }).catch(() => {
    setSrc('is-error', '内置字库清单取不到，可用本机字体');
  });
}

/* ---------- 事件 ---------- */

el.text.addEventListener('input', () => {
  state.text = el.text.value;
  refreshText();
});

el.libSelect.addEventListener('change', () => {
  const entry = findFont(state.libData, el.libSelect.value);
  if (entry) loadBuiltin(entry);
});

el.localBtn.addEventListener('click', async () => {
  const f = await openLocalFontPicker();
  if (!f) return;
  setSrc('', `正在解析「${esc(f._zh || f.family)}」…`);
  try {
    applyFont(await readLocalFont(f));
  } catch (err) {
    setSrc('is-error', `解析失败：${esc(err.message)}`);
  }
});

function bindChips(container, key, onPick) {
  container.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    container.querySelectorAll('.chip').forEach((c) => c.classList.toggle('is-active', c === chip));
    state[key] = chip.dataset[key];
    el.borderRange.disabled = state.style === 'bai';
    el.borderRange.style.opacity = state.style === 'bai' ? 0.45 : 1;
    onPick && onPick();
    render();
  });
}

bindChips(el.styleChips, 'style');
bindChips(el.layoutChips, 'layout');
bindChips(el.dirChips, 'dir');

el.borderRange.addEventListener('input', () => {
  state.border = Number(el.borderRange.value) / 100;
  el.borderVal.textContent = `${el.borderRange.value}%`;
  render();
});

el.padRange.addEventListener('input', () => {
  state.pad = Number(el.padRange.value) / 100;
  el.padVal.textContent = `${el.padRange.value}%`;
  render();
});

el.sizeRange.addEventListener('input', () => {
  state.size = Number(el.sizeRange.value);
  el.sizeVal.textContent = `${state.size} mm`;
  render();
});

el.inkColor.addEventListener('input', () => {
  state.ink = el.inkColor.value;
  render();
});

el.pngBtn.addEventListener('click', () => {
  el.canvas.toBlob((blob) => {
    if (!blob) { toast('导出失败', true); return; }
    download(blob, `印章-${safeName(state.text)}-${state.style === 'zhu' ? '朱文' : '白文'}.png`);
    toast('已导出 PNG（600dpi）');
  }, 'image/png');
});

el.svgBtn.addEventListener('click', () => {
  if (!svgCache) { toast('先输入文字', true); return; }
  download(new Blob([svgCache], { type: 'image/svg+xml;charset=utf-8' }),
    `印章-${safeName(state.text)}-${state.style === 'zhu' ? '朱文' : '白文'}.svg`);
  toast('已导出 SVG，路径可在 AI / Inkscape 里继续改');
});

el.borderRange.disabled = true;
el.borderRange.style.opacity = 0.45;
loadLibraryList();
