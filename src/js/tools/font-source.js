/**
 * 三个工具页（子集生成 / 字体体检 / 印稿生成）共用的字体入口。
 * 内置字体库、本机字体、拖进来的文件，最终都归一成 { font, buffer, label, sub }。
 */

import { unwrapTtc, readFontMeta } from '../core/fontkit.js';
import { SITE_ROOT } from '../core/paths.js';
import { toast as showToast, size, escHtml } from '../core/dom.js';
import { setScrollLock } from '../core/scroll-lock.js';

export const OK_EXT = ['ttf', 'otf', 'woff', 'ttc', 'otc'];

/** 字体格式判断，给体检报告用 */
export function fmtOf(buffer) {
  const dv = new DataView(buffer);
  if (dv.byteLength < 12) return '未知';
  const tag = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (tag === 'ttcf') return 'TTC 字体集合';
  if (tag === 'OTTO') return 'OpenType · CFF 三次曲线';
  if (tag === 'wOFF') return 'WOFF 网页字体';
  if (tag === 'wOF2') return 'WOFF2 网页字体';
  if (tag === 'true' || tag === 0x00010000) return 'TrueType · 二次曲线';
  return `未知（${tag}）`;
}

export async function loadLibrary() {
  const res = await fetch(`${SITE_ROOT}fonts/fonts.json`);
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

/** 把内置字体按分类塞进 <select>；filter 返回 true 的才要 */
export function fillLibrary(select, data, filter) {
  const cats = (data.categories || [])
    .map((c) => ({ ...c, fonts: data.fonts.filter((f) => f.cat === c.key && (!filter || filter(f))) }))
    .filter((c) => c.fonts.length);
  const total = cats.reduce((n, c) => n + c.fonts.length, 0);
  if (!total) {
    select.hidden = true;
    return 0;
  }
  select.innerHTML =
    '<option value="">从内置字体库选一款…</option>' +
    cats.map((c) => `<optgroup label="${c.label}（${c.fonts.length}）">${c.fonts
      .map((f) => `<option value="${escHtml(f.path)}">${escHtml(f.name)} · ${fmtNum(f.chars)} 字</option>`)
      .join('')}</optgroup>`).join('');
  select.hidden = false;
  return total;
}

export function findFont(data, value) {
  return (data.fonts || []).find((f) => f.path === value || f.file === value || f.name === value) || null;
}

export async function fetchBuffer(url, onProgress, { idle = 20000 } = {}) {
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), idle);
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), idle); };
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0);
    if (!res.body || !onProgress || !total) return await res.arrayBuffer();

    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bump();
      chunks.push(value);
      got += value.length;
      onProgress(got / total);
    }
    const out = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out.buffer;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('下载卡住了，换下一个地址');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 统一入口：拿到 buffer 后拆 TTC、解析、留一份原始字节 */
export async function makeFont(buffer, label, sub) {
  let buf = buffer;
  let note = '';
  const ttc = unwrapTtc(buffer, label || '');
  if (ttc) {
    buf = ttc.buffer;
    note = `TTC 第 ${ttc.index + 1}/${ttc.total} 个字面${ttc.name ? `「${ttc.name}」` : ''}`;
  }
  const font = opentype.parse(buf);
  const cmap = font.tables.cmap && font.tables.cmap.glyphIndexMap;
  // 只想知道「有没有」，for...in 遇到第一个键就停，不必先铺一张键数组
  let hasChar = false;
  if (cmap && typeof cmap === 'object') {
    for (const key in cmap) { void key; hasChar = true; break; }
  }
  if (!hasChar) throw new Error('这个字体没有字符映射表（cmap 为空）');
  return { font, buffer: buf, label: label || '未命名字体', sub: sub || '', note };
}

export function pickFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.ttf,.otf,.woff,.ttc,.otc';
    input.addEventListener('change', () => resolve(input.files && input.files[0]));
    input.click();
  });
}

export async function readUpload(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!OK_EXT.includes(ext)) {
    throw new Error(ext === 'woff2' ? 'WOFF2 需要 brotli 解压，请先另存为 ttf / otf / woff' : `不支持 .${ext} 文件`);
  }
  const buffer = await file.arrayBuffer();
  return makeFont(buffer, file.name.replace(/\.[^.]+$/, ''), `${file.name} · ${size(file.size)}`);
}

/** 本机字体：先取列表（带中文名），选中后再取 blob 解析 */
export async function listLocalFonts() {
  if (typeof window.queryLocalFonts !== 'function') {
    throw new Error('当前浏览器不支持读取本机字体（需 Chrome / Edge 103+ 并允许授权）');
  }
  const all = await window.queryLocalFonts();
  const seen = new Map();
  for (const f of all) {
    const key = `${f.postscriptName}__${f.style}`;
    if (!seen.has(key)) seen.set(key, f);
  }
  const list = [...seen.values()];
  // 中文名读 name 表，失败就退回家族名
  await Promise.all(list.map(async (f) => {
    try {
      const meta = await readFontMeta(f);
      f._zh = meta.zh;
      f._cjk = meta.cjk;
    } catch (e) { f._zh = ''; f._cjk = false; }
  }));
  list.sort((a, b) => (a._zh || a.family).localeCompare(b._zh || b.family, 'zh-Hans-CN'));
  return list;
}

export async function readLocalFont(f) {
  const blob = await f.blob();
  const buffer = await blob.arrayBuffer();
  const label = f._zh || f.family;
  return makeFont(buffer, label, `${f.family} · ${f.style || 'Regular'} · ${size(buffer.byteLength)}`);
}

/* ---------- 本机字体选择弹窗（三个页面共用） ---------- */

let pickerPromise = null;
let pickerCache = null;

export function openLocalFontPicker() {
  if (pickerPromise) return pickerPromise;

  pickerPromise = new Promise((resolve) => {
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `
      <div class="modal-backdrop" data-close></div>
      <div class="modal-body lf-picker" role="dialog" aria-modal="true">
        <button class="modal-close" type="button" data-close aria-label="关闭">×</button>
        <div class="modal-head" style="display:block">
          <div class="modal-title">本机字体</div>
          <div class="modal-sub" id="lfCount">读取中…</div>
        </div>
        <div class="local-search-wrap">
          <input class="local-search" id="lfSearch" placeholder="搜索字体名 / 家族名，如 雅黑、宋、Kai">
          <div class="local-filters">
            <button class="lf-chip is-active" data-filter="all" type="button">全部</button>
            <button class="lf-chip" data-filter="cjk" type="button">中文字体</button>
            <button class="lf-chip" data-filter="latin" type="button">英文字体</button>
          </div>
        </div>
        <div class="modal-scroll">
          <div class="local-font-list" id="lfList"></div>
        </div>
      </div>`;
    document.body.appendChild(modal);
    setScrollLock('lf-picker', true);

    const listEl = modal.querySelector('#lfList');
    const searchEl = modal.querySelector('#lfSearch');
    const countEl = modal.querySelector('#lfCount');
    let all = [];
    let filter = 'all';

    const close = (val) => {
      modal.remove();
      setScrollLock('lf-picker', false);
      pickerPromise = null;
      resolve(val || null);
    };

    modal.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) close(null);
    });

    const render = () => {
      const q = searchEl.value.trim().toLowerCase();
      const rows = all.filter((f) => {
        if (filter === 'cjk' && !f._cjk) return false;
        if (filter === 'latin' && f._cjk) return false;
        if (!q) return true;
        return `${f._zh} ${f.family} ${f.postscriptName} ${f.fullName}`.toLowerCase().includes(q);
      }).slice(0, 300);
      countEl.textContent = `共 ${fmtNum(all.length)} 个字体${rows.length < all.length ? ` · 当前列出 ${fmtNum(rows.length)} 个` : ''}`;
      listEl.innerHTML = rows.map((f) =>
        `<button class="local-item" data-i="${all.indexOf(f)}" type="button">
          <span class="lf-name">${escHtml(f._zh || f.family)}</span>
          <span class="lf-style">${escHtml(f.family)} · ${escHtml(f.style || 'Regular')}</span>
          <span class="lf-ps">${escHtml(f.postscriptName)}</span>
        </button>`).join('') || '<div class="lf-empty">没有匹配的字体</div>';
    };

    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.local-item');
      if (!btn) return;
      const f = all[Number(btn.dataset.i)];
      if (f) close(f);
    });
    searchEl.addEventListener('input', render);
    modal.querySelector('.local-filters').addEventListener('click', (e) => {
      const chip = e.target.closest('.lf-chip');
      if (!chip) return;
      filter = chip.dataset.filter;
      modal.querySelectorAll('.lf-chip').forEach((c) => c.classList.toggle('is-active', c === chip));
      render();
    });

    (async () => {
      try {
        all = pickerCache || (pickerCache = await listLocalFonts());
        countEl.textContent = `共 ${fmtNum(all.length)} 个字体`;
        render();
        searchEl.focus();
      } catch (err) {
        countEl.textContent = err.message;
      }
    })();
  });

  return pickerPromise;
}

/* ---------- 字体来源装配（体检 / 子集 / 印稿三页共用） ---------- */

/**
 * 把「内置字库下拉 + 本机字体 + 拖入文件」这一套接起来。
 *
 * 三个工具页原来的写法几乎逐行相同，只有几处不一样，都做成选项：
 *   lastKeys      记住上次用的字体（读第一个命中的，写回第一个）
 *   filter        内置库里哪些字体能选（印稿只要篆书 / 金石）
 *   subWithSize   副标题要不要带体积（印稿的副标题只放文件名）
 *   pickDefault   没记住上次的选择时，默认挑哪一款
 *   onLibrary     清单到位后想补点自家文案（拿得到数量）
 *   onLibraryFail 清单取不到时怎么提示
 *   onFont        最终拿到字体，交给各页自己的 applyFont
 */
export function createFontSource({
  srcState, select, localBtn, fileBtn, dropZone,
  lastKeys = ['fontviewer:last-font'],
  filter,
  subWithSize = true,
  pickDefault,
  onLibrary,
  onLibraryFail,
  onFont
}) {
  let libData = null;

  const setSrc = (cls, html) => {
    srcState.className = 'src-state' + (cls ? ` ${cls}` : '');
    srcState.innerHTML = html;
  };

  const readLast = () => {
    for (const key of lastKeys) {
      try {
        const v = localStorage.getItem(key);
        if (v) return v;
      } catch (e) { /* 隐私模式下读不到就算了 */ }
    }
    return '';
  };

  const saveLast = (path) => {
    try { localStorage.setItem(lastKeys[0], path); } catch (e) { /* ignore */ }
  };

  async function loadBuiltin(entry) {
    setSrc('', `正在下载「${escHtml(entry.name)}」… <span data-progress>0%</span>`);
    const bar = srcState.querySelector('[data-progress]');
    try {
      const buffer = await fetchBuffer(entry.path, (p) => { if (bar) bar.textContent = `${Math.round(p * 100)}%`; });
      const meta = subWithSize
        ? `${entry.file || entry.name} · ${size(buffer.byteLength)}`
        : `${entry.file || entry.name}`;
      onFont(await makeFont(buffer, entry.name, meta));
      saveLast(entry.path);
    } catch (err) {
      setSrc('is-error', `加载失败：${escHtml(err.message)}`);
    }
  }

  async function useFile(file) {
    if (!file) return;
    setSrc('', `正在解析「${escHtml(file.name)}」…`);
    try {
      onFont(await readUpload(file));
    } catch (err) {
      setSrc('is-error', `解析失败：${escHtml(err.message)}`);
    }
  }

  function loadLibraryList() {
    loadLibrary().then((data) => {
      libData = data;
      const n = fillLibrary(select, data, filter);
      if (onLibrary) onLibrary(data, n, setSrc);
      if (!n) return;
      const want = readLast();
      const entry = (want && findFont(data, want)) || (pickDefault ? pickDefault(data) : null);
      if (entry) {
        select.value = entry.path;
        loadBuiltin(entry);
      }
    }).catch((err) => {
      if (onLibraryFail) onLibraryFail(err, setSrc);
      else select.hidden = true;
    });
  }

  select.addEventListener('change', () => {
    const entry = findFont(libData, select.value);
    if (entry) loadBuiltin(entry);
  });

  if (localBtn) {
    localBtn.addEventListener('click', async () => {
      const f = await openLocalFontPicker();
      if (!f) return;
      setSrc('', `正在解析「${escHtml(f._zh || f.family)}」…`);
      try {
        onFont(await readLocalFont(f));
      } catch (err) {
        setSrc('is-error', `解析失败：${escHtml(err.message)}`);
      }
    });
  }

  if (fileBtn) fileBtn.addEventListener('click', async () => { await useFile(await pickFile()); });

  if (dropZone) {
    dropZone.addEventListener('click', async () => { await useFile(await pickFile()); });
    ['dragenter', 'dragover'].forEach((t) => dropZone.addEventListener(t, (e) => {
      e.preventDefault();
      dropZone.classList.add('is-over');
    }));
    ['dragleave', 'drop'].forEach((t) => dropZone.addEventListener(t, (e) => {
      e.preventDefault();
      dropZone.classList.remove('is-over');
    }));
    dropZone.addEventListener('drop', (e) => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) useFile(file);
    });
    // 整页拖拽也能接：拖到页面别处松手，一样当成给这个工具选字体
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      if (dropZone.contains(e.target)) return;
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) useFile(file);
    });
  }

  return {
    setSrc,
    loadBuiltin,
    useFile,
    loadLibraryList,
    get libData() { return libData; }
  };
}

/* ---------- 小工具 ----------
 * 转义、体积、码点、文件名清洗、下载、提示条都归一在 core/dom.js，
 * 这里按工具页惯用的名字转出去，各调用点不用改。
 */

export {
  escHtml as esc, size as sizeText, hex, safeName, downloadBlob as download
} from '../core/dom.js';

export function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

/** 提示条：三个工具页都没有预置 #toast，第一次用到时补一个，之后复用 */
let toastEl = null;

export function toast(msg, isError) {
  if (!toastEl || !toastEl.isConnected) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    document.body.appendChild(toastEl);
  }
  showToast(toastEl, msg, isError, 2600);
}

/** GB2312 字符集搬到了 core/gb2312.js（反混淆的候选池也要用，不能依赖 UI 层）。这里转出去，老调用点不用改 */
export { gb2312Chars, gb2312Symbols } from '../core/gb2312.js';
