/**
 * 三个工具页（子集生成 / 字体体检 / 印稿生成）共用的字体入口。
 * 内置字体库、本机字体、拖进来的文件，最终都归一成 { font, buffer, label, sub }。
 */

import { unwrapTtc, readFontMeta } from '../core/fontkit.js';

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
  const res = await fetch('./fonts/fonts.json');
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
      .map((f) => `<option value="${esc(f.path)}">${esc(f.name)} · ${fmtNum(f.chars)} 字</option>`)
      .join('')}</optgroup>`).join('');
  select.hidden = false;
  return total;
}

export function findFont(data, value) {
  return (data.fonts || []).find((f) => f.path === value || f.file === value || f.name === value) || null;
}

export async function fetchBuffer(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  if (!res.body || !onProgress || !total) return res.arrayBuffer();

  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(got / total);
  }
  const out = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out.buffer;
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
  if (!cmap || !Object.keys(cmap).length) throw new Error('这个字体没有字符映射表（cmap 为空）');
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
  return makeFont(buffer, file.name.replace(/\.[^.]+$/, ''), `${file.name} · ${sizeText(file.size)}`);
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
  return makeFont(buffer, label, `${f.family} · ${f.style || 'Regular'} · ${sizeText(buffer.byteLength)}`);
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
    document.body.style.overflow = 'hidden';

    const listEl = modal.querySelector('#lfList');
    const searchEl = modal.querySelector('#lfSearch');
    const countEl = modal.querySelector('#lfCount');
    let all = [];
    let filter = 'all';

    const close = (val) => {
      modal.remove();
      document.body.style.overflow = '';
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
          <span class="lf-name">${esc(f._zh || f.family)}</span>
          <span class="lf-style">${esc(f.family)} · ${esc(f.style || 'Regular')}</span>
          <span class="lf-ps">${esc(f.postscriptName)}</span>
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

/* ---------- 小工具 ---------- */

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

export function sizeText(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function hex(cp) {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeName(s) {
  return String(s || '字体').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || '字体';
}

let toastEl = null;
let toastTimer = 0;
export function toast(msg, isError) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = msg;
  toastEl.classList.toggle('is-error', !!isError);
  toastEl.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), 2600);
}

/** GB2312 字符集：用浏览器自带的 gbk 解码表现取，不用额外数据文件 */
export function gb2312Chars(level) {
  let dec;
  try { dec = new TextDecoder('gbk'); } catch (e) { return []; }
  const ranges = level === 1 ? [[0xB0, 0xD7]] : level === 2 ? [[0xD8, 0xF7]] : [[0xB0, 0xF7]];
  const out = [];
  const buf = new Uint8Array(2);
  for (const [from, to] of ranges) {
    for (let hi = from; hi <= to; hi++) {
      for (let lo = 0xA1; lo <= 0xFE; lo++) {
        buf[0] = hi; buf[1] = lo;
        const ch = dec.decode(buf);
        if (ch && ch !== '\uFFFD' && /[\u4E00-\u9FFF]/.test(ch)) out.push(ch);
      }
    }
  }
  return out;
}

/** GB2312 里的符号区（全角标点、制表符等），A1A1–A9FE */
export function gb2312Symbols() {
  let dec;
  try { dec = new TextDecoder('gbk'); } catch (e) { return []; }
  const out = [];
  const buf = new Uint8Array(2);
  for (let hi = 0xA1; hi <= 0xA9; hi++) {
    for (let lo = 0xA1; lo <= 0xFE; lo++) {
      buf[0] = hi; buf[1] = lo;
      const ch = dec.decode(buf);
      if (ch && ch !== '\uFFFD' && !/[\u4E00-\u9FFF\uE000-\uF8FF]/.test(ch)) out.push(ch);
    }
  }
  return [...new Set(out)];
}
