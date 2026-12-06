/**
 * 图标字体拆 SVG
 *
 * 图标字体本质上就是「每个字形一条轮廓」，所以完全不需要渲染：opentype 的
 * glyph.getPath() 拿到命令，toPathData() 直接吐出 SVG 的 d 属性，外接框就是 viewBox。
 * 一行代码换一个矢量图标，比任何截图转矢量靠谱得多。
 *
 * 名字的来源：字形名（post 表里有就留着，arrow-left 这种）、没有就用码点 i-e600。
 */

import {
  loadLibrary, findFont, fetchBuffer, makeFont, readUpload, readLocalFont, OK_EXT
} from '../font/source.js';
import { openLocalFontPicker } from '../ui/local-font-picker.js';
import { SITE_ROOT } from '../core/paths.js';
import {
  $, copyText, downloadBlob, hex, safeName, escHtml as esc, size as sizeText
} from '../core/dom.js';
import { fillLibrary, toast, bindFilePicker } from './page-kit.js';
import { makeZip } from '../core/zip.js';
import { createStore, localPersist } from '../core/signal.js';
import { bindAll } from '../core/bind.js';

const PAGE = 240;

const state = {
  label: '',
  upm: 1000,
  icons: [],       // { cp, name, id, d, vb }
  view: [],        // 当前过滤后的列表
  shown: 0,
  picked: new Set(),
  lib: null
};

/** 唯一一个配置项：先看哪段码位。选过就记住，下次拆同类图标字体不用再挑 */
const cfg = createStore({ range: 'pua' }, { persist: localPersist('icons:settings'), version: 1 });

const el = {
  libSelect: $('libSelect'),
  fileInput: $('fileInput'),
  localBtn: $('localBtn'),
  fileBtn: $('fileBtn'),
  srcState: $('srcState'),
  drop: $('dropZone'),
  gridCard: $('gridCard'),
  filter: $('filter'),
  selAll: $('selAll'),
  selNone: $('selNone'),
  selVisible: $('selVisible'),
  grid: $('iconGrid'),
  moreBtn: $('moreBtn'),
  pickHint: $('pickHint'),
  stTotal: $('stTotal'),
  stPath: $('stPath'),
  stPick: $('stPick'),
  dlSprite: $('dlSprite'),
  dlSingle: $('dlSingle'),
  copyCss: $('copyCss'),
  copyPaths: $('copyPaths'),
  outHint: $('outHint')
};

/* ---------- 解析 -------------------------- */

function glyphId(cp, name) {
  const raw = String(name || '').trim();
  const usable = raw && !/^(uni|glyph|cid|index)[0-9a-f]{4,}$/i.test(raw) && !/^\./.test(raw);
  const base = usable ? raw.replace(/[^A-Za-z0-9_-]+/g, '-') : `i-${hex(cp).toLowerCase()}`;
  return base;
}

function extract(font, label) {
  const upm = font.unitsPerEm || 1000;
  const cmap = (font.tables.cmap && font.tables.cmap.glyphIndexMap) || {};
  const cps = Object.keys(cmap).map(Number).sort((a, b) => a - b);
  const icons = [];

  for (const cp of cps) {
    const glyph = font.glyphs.get(cmap[cp]);
    if (!glyph) continue;
    let path;
    try { path = glyph.getPath(0, 0, upm); } catch (e) { continue; }
    if (!path || !path.commands || !path.commands.length) continue;
    let d = '';
    try { d = path.toPathData(3); } catch (e) { continue; }
    if (!d) continue;
    let bb;
    try { bb = path.getBoundingBox(); } catch (e) { bb = null; }
    if (!bb || !(bb.x2 > bb.x1) || !(bb.y2 > bb.y1)) continue;
    const pad = Math.max(1, upm * 0.002);
    icons.push({
      cp,
      name: glyph.name || '',
      id: glyphId(cp, glyph.name),
      d,
      vb: `${(bb.x1 - pad).toFixed(1)} ${(bb.y1 - pad).toFixed(1)} ${(bb.x2 - bb.x1 + pad * 2).toFixed(1)} ${(bb.y2 - bb.y1 + pad * 2).toFixed(1)}`
    });
  }

  // id 撞车时补码点（图标字体里 .notdef 变异名常常重复）
  const seen = new Map();
  for (const ic of icons) {
    const n = seen.get(ic.id) || 0;
    seen.set(ic.id, n + 1);
    if (n) ic.id = `${ic.id}-${hex(ic.cp).toLowerCase()}`;
  }

  state.icons = icons;
  state.view = icons;
  state.picked.clear();
  state.shown = 0;
  state.label = label;
  state.upm = upm;

  el.stTotal.textContent = String(cps.length);
  el.stPath.textContent = String(icons.length);
  el.gridCard.hidden = false;
  applyFilter();
}

function applyFilter() {
  const mode = cfg.get('range');
  const q = el.filter.value.trim().toLowerCase();
  state.view = state.icons.filter((ic) => {
    if (mode === 'pua' && !(ic.cp >= 0xE000 && ic.cp <= 0xF8FF)) return false;
    if (mode === 'cjk' && !(ic.cp >= 0x4E00 && ic.cp <= 0x9FFF)) return false;
    if (mode === 'latin' && !(ic.cp >= 0x20 && ic.cp <= 0x24F)) return false;
    if (!q) return true;
    return hex(ic.cp).toLowerCase().includes(q) || ic.name.toLowerCase().includes(q) || ic.id.toLowerCase().includes(q);
  });
  state.shown = 0;
  el.grid.innerHTML = '';
  renderMore();
  el.pickHint.textContent = `${state.view.length} 个匹配 · 已选 ${state.picked.size}`;
  syncButtons();
}

function renderMore() {
  const next = state.view.slice(state.shown, state.shown + PAGE);
  el.grid.insertAdjacentHTML('beforeend', next.map((ic) => {
    const on = state.picked.has(ic.cp) ? ' is-on' : '';
    const name = ic.name && ic.name !== ic.id ? esc(ic.name) : '';
    return `<button class="icon-cell${on}" type="button" data-cp="${ic.cp}" title="U+${hex(ic.cp)} ${name}">
      <svg viewBox="${ic.vb}" aria-hidden="true"><path d="${ic.d}"/></svg>
      <span class="icon-cp">${hex(ic.cp)}</span>
      ${name ? `<span class="icon-name">${name}</span>` : ''}
    </button>`;
  }).join(''));
  state.shown += next.length;
  el.moreBtn.hidden = state.shown >= state.view.length;
  if (el.moreBtn.hidden) el.moreBtn.textContent = '显示更多';
  else el.moreBtn.textContent = `显示更多（${state.shown} / ${state.view.length}）`;
}

function syncButtons() {
  const n = state.picked.size;
  el.stPick.textContent = String(n);
  el.dlSprite.disabled = !n;
  el.dlSingle.disabled = !n;
  el.pickHint.textContent = `${state.view.length} 个匹配 · 已选 ${n}`;
}

/* ---------- 导出 ---------- */

function pickedIcons() {
  return state.icons.filter((ic) => state.picked.has(ic.cp));
}

const TILE = 44;      // 预览格边长
const GAP = 6;
const COLS = 8;       // 预览最多排 8 列
const INSET = 8;      // 格内留白，图形实际画 28×28

/**
 * 导出的 sprite 既是能用的 sprite，也是能直接打开看的预览图。
 * 老版本在根节点上写了 display:none，用 <use href="sprite.svg#id"> 没问题，
 * 但文件本身点开是一片空白——没人能确认里面到底有没有东西。
 * 所以把 <symbol> 留在根上（symbol 从不直接渲染，不影响当 sprite 用），
 * 另加一组纯展示用的 <use> 预览格；只想当 sprite 的话，整段 <g id="preview"> 可以删掉。
 */
function spriteText() {
  const items = pickedIcons();
  const n = items.length;
  const cols = Math.min(COLS, Math.max(n, 1));
  const rows = Math.ceil(n / cols);
  const w = cols * TILE + (cols + 1) * GAP;
  const h = rows * TILE + (rows + 1) * GAP;

  const tiles = items.map((ic, i) => {
    const x = GAP + (i % cols) * (TILE + GAP);
    const y = GAP + Math.floor(i / cols) * (TILE + GAP);
    return `    <rect x="${x}" y="${y}" width="${TILE}" height="${TILE}" rx="6" fill="#f1f3f7"/>
    <use href="#${ic.id}" x="${x + INSET}" y="${y + INSET}" width="${TILE - INSET * 2}" height="${TILE - INSET * 2}" fill="#20242c"/>`;
  }).join('\n');

  const body = items.map((ic) => `  <symbol id="${ic.id}" viewBox="${ic.vb}"><title>${ic.id} · U+${hex(ic.cp)}</title><path d="${ic.d}"/></symbol>`).join('\n');

  return `<!-- 图标字体拆出的 sprite：${esc(state.label)}，共 ${n} 个
     用法：<svg class="icon"><use href="sprite.svg#${items[0] ? items[0].id : 'i-e600'}"></use></svg>
     下面 <g id="preview"> 只是给「直接打开这个文件」用的预览格，当 sprite 引入时不会渲染，嫌大可整段删掉。 -->
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <g id="preview" fill="currentColor">
${tiles}
  </g>
${body}
</svg>`;
}

function singleSvg(ic, size = 24) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ic.vb}" width="${size}" height="${size}" fill="currentColor">
  <path d="${ic.d}"/>
</svg>`;
}

el.dlSprite.addEventListener('click', () => {
  if (!state.picked.size) return;
  downloadBlob(new Blob([spriteText()], { type: 'image/svg+xml' }), `${safeName(state.label)}-sprite.svg`);
  toast(`sprite 已导出，${state.picked.size} 个图标`);
});

/**
 * 逐个下载改成一个 zip。
 * 原来是一个图标一次 downloadBlob，隔 120ms 点一下——选三十个，浏览器就问三十遍
 * 「是否允许多个文件下载」，问烦了就静默拦掉；选几千个等于不可用。
 * 现在本地打包一次下完，文件名保持 <id>.svg，解压即用。
 */
el.dlSingle.addEventListener('click', async () => {
  const items = pickedIcons();
  if (!items.length) return;
  el.dlSingle.disabled = true;
  const label = `${safeName(state.label)}-svg.zip`;
  try {
    const zip = await makeZip(
      items.map((ic) => ({ name: `${safeName(ic.id)}.svg`, data: singleSvg(ic) })),
      {
        onProgress: (done, total) => {
          el.outHint.textContent = `正在打包 ${done} / ${total}…`;
        }
      }
    );
    downloadBlob(zip, label);
    const kb = Math.round(zip.size / 1024);
    el.outHint.textContent = `已打包 ${items.length} 个 SVG · ${label} · ${kb < 1024 ? `${kb} KB` : `${(kb / 1024).toFixed(1)} MB`}`;
    toast(`已打包 ${items.length} 个 SVG`);
  } catch (e) {
    el.outHint.textContent = '';
    toast(e.message || '打包失败', true);
  } finally {
    el.dlSingle.disabled = !state.picked.size;
  }
});

el.copyCss.addEventListener('click', () => {
  const items = pickedIcons();
  const first = items[0];
  const css = `.icon {
  display: inline-block;
  width: 1em;
  height: 1em;
  fill: currentColor;
  vertical-align: -0.125em;
}
`;
  const html = first
    ? `<svg class="icon" aria-hidden="true"><use href="sprite.svg#${first.id}"></use></svg>`
    : '';
  copyText(`${css}\n<!-- 用法 -->\n${html}`, () => toast('用法已复制'), () => toast('复制失败', true));
});

el.copyPaths.addEventListener('click', () => {
  const items = pickedIcons();
  if (!items.length) return;
  const map = {};
  for (const ic of items) map[ic.id] = { codepoint: `U+${hex(ic.cp)}`, viewBox: ic.vb, path: ic.d };
  copyText(JSON.stringify(map, null, 2), () => toast(`已复制 ${items.length} 条 path`), () => toast('复制失败', true));
});

/* ---------- 选字体 ---------- */

async function pickFromLibrary(value) {
  if (!value) return null;
  const meta = findFont(state.lib, value);
  if (!meta) throw new Error('字体库里找不到这一款');
  const urls = [meta.path, `${SITE_ROOT}fonts/${encodeURI(meta.file)}`];
  let lastErr = null;
  for (const url of urls) {
    try {
      const buf = await fetchBuffer(url, null);
      return await makeFont(buf, meta.name, `内置字库 · ${sizeText(buf.byteLength)}`);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('下载失败');
}

function setFont(res) {
  el.srcState.classList.add('is-done');
  el.srcState.classList.remove('is-error');
  el.srcState.innerHTML = `<span class="name">${esc(res.label)}</span> <span class="hint">${esc(res.sub || '')}</span>`;
  try {
    extract(res.font, res.label);
  } catch (e) {
    el.srcState.classList.add('is-error');
    el.srcState.textContent = e.message;
  }
}

/* ---------- 事件 ---------- */

bindFilePicker({
  input: el.fileInput,
  buttons: [el.fileBtn],
  dropZone: el.drop,
  exts: OK_EXT,
  onFile: async (f) => {
    try { setFont(await readUpload(f)); } catch (e) {
      el.srcState.classList.add('is-error');
      el.srcState.textContent = e.message;
    }
  }
});
el.localBtn.addEventListener('click', async () => {
  try {
    const f = await openLocalFontPicker();
    if (f) setFont(await readLocalFont(f));
  } catch (e) { el.srcState.classList.add('is-error'); el.srcState.textContent = e.message; }
});
el.libSelect.addEventListener('change', async (e) => {
  if (!e.target.value) return;
  el.srcState.textContent = '正在读字体…';
  try { setFont(await pickFromLibrary(e.target.value)); } catch (err) {
    el.srcState.classList.add('is-error');
    el.srcState.textContent = err.message;
  }
});

bindAll(document.body, cfg);
cfg.subscribe(() => applyFilter());
el.filter.addEventListener('input', applyFilter);
el.moreBtn.addEventListener('click', renderMore);

el.grid.addEventListener('click', (e) => {
  const cell = e.target.closest('.icon-cell');
  if (!cell) return;
  const cp = Number(cell.dataset.cp);
  if (state.picked.has(cp)) state.picked.delete(cp); else state.picked.add(cp);
  cell.classList.toggle('is-on', state.picked.has(cp));
  syncButtons();
});

el.selAll.addEventListener('click', () => {
  state.view.forEach((ic) => state.picked.add(ic.cp));
  document.querySelectorAll('.icon-cell').forEach((c) => c.classList.add('is-on'));
  syncButtons();
});
el.selNone.addEventListener('click', () => {
  state.picked.clear();
  document.querySelectorAll('.icon-cell').forEach((c) => c.classList.remove('is-on'));
  syncButtons();
});
el.selVisible.addEventListener('click', () => {
  state.view.slice(0, state.shown).forEach((ic) => state.picked.add(ic.cp));
  document.querySelectorAll('.icon-cell').forEach((c) => c.classList.add('is-on'));
  syncButtons();
});

(async () => {
  try {
    state.lib = await loadLibrary();
    fillLibrary(el.libSelect, state.lib);
  } catch (e) { /* 离线也能用上传 */ }
})();