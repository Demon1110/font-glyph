/**
 * 字体转 WOFF 页
 *
 * 业务只有三步：读文件 → 交给 font/woff.js 转 → 渲染结果、给下载。
 * 二进制的事全在 font 层，这里不碰 DataView；.ttc 借用 fontkit 的 unwrapTtc 拆面。
 */

import { $, escHtml, size, safeName, copyText, downloadBlob } from '../core/dom.js';
import { bindFilePicker, toast } from './page-kit.js';
import { faceNameFromBuffer, unwrapTtc } from '../font/fontkit.js';
import { toWoff } from '../font/woff.js';

const el = {
  input: $('fileInput'),
  fileBtn: $('fileBtn'),
  drop: $('dropZone'),
  srcState: $('srcState'),
  tableCard: $('tableCard'),
  tableBox: $('tableBox'),
  tableHint: $('tableHint'),
  dlBtn: $('dlBtn'),
  copyBtn: $('copyCssBtn'),
  cssActions: $('cssActions'),
  cssText: $('cssText'),
  hint: $('buildHint'),
  src: $('stSrc'),
  out: $('stOut'),
  cut: $('stCut'),
  tables: $('stTables'),
  kind: $('stKind'),
  ms: $('stMs'),
};

let busy = false;
let current = null;      // { bytes, filename, family, css }

const setState = (html, cls = '') => {
  el.srcState.className = 'src-state' + (cls ? ' ' + cls : '');
  el.srcState.innerHTML = html;
};

const setStats = (map) => {
  Object.entries(map).forEach(([k, v]) => { el[k].textContent = v; });
};

/** 表清单：条越满，说明这张表压得越狠；压不动的标灰写「原样」 */
function renderTables(res) {
  const maxSave = Math.max(1, ...res.tables.map((t) => t.orig - t.comp));
  const raw = res.tables.filter((t) => t.comp === t.orig).length;

  el.tableBox.innerHTML = res.tables.map((t) => {
    const isRaw = t.comp === t.orig;
    const pct = isRaw ? 0 : ((t.orig - t.comp) / maxSave) * 100;
    return `<div class="wt-row${isRaw ? ' is-raw' : ''}">
      <span class="wt-tag">${escHtml(t.tag)}</span>
      <span class="wt-bar"><i style="width:${pct.toFixed(1)}%"></i></span>
      <span class="wt-num">${size(t.orig)}${isRaw ? ' · 原样' : ` → ${size(t.comp)}`}</span>
    </div>`;
  }).join('');

  el.tableHint.textContent = raw
    ? `${res.numTables} 张表，其中 ${raw} 张压不动，按原样存`
    : `${res.numTables} 张表，全部压缩`;
  el.tableCard.hidden = false;
}

function cssSnippet(family, filename) {
  return `@font-face {
  font-family: "${family}";
  src: url("${filename}") format("woff");
  font-weight: normal;
  font-style: normal;
  font-display: swap;
}`;
}

async function handleFile(file) {
  if (!file || busy) return;

  const lower = file.name.toLowerCase();
  if (lower.endsWith('.woff2')) return toast('WOFF2 要用 brotli 解码，本页不处理，请先转回 ttf', true);
  if (lower.endsWith('.woff')) return toast('这已经是 WOFF 了，本页只做 ttf / otf → woff', true);

  busy = true;
  current = null;
  el.dlBtn.disabled = true;
  el.cssActions.hidden = true;
  el.cssText.hidden = true;
  el.hint.textContent = '';
  setState(`<span class="name">${escHtml(file.name)}</span> · 读取中…`);

  try {
    const ab = await file.arrayBuffer();
    let buf = new Uint8Array(ab);
    let family = '';
    let faceNote = '';

    // 字体集合：拆出第一个（名字对得上的那个）字面再转
    if (String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) === 'ttcf') {
      const face = unwrapTtc(ab, file.name);
      if (!face) throw new Error('这个 .ttc 里没拆出可用的字面');
      buf = new Uint8Array(face.buffer);
      family = face.name;
      faceNote = ` · 取第 ${face.index + 1}/${face.total} 个字面`;
    } else {
      const nm = faceNameFromBuffer(new DataView(buf.buffer, buf.byteOffset, buf.byteLength), 0);
      family = nm.zh || nm.en;
    }

    const t0 = performance.now();
    const res = await toWoff(buf, {
      onProgress: (done, total) => { el.dlBtn.textContent = `压缩中 ${done}/${total}`; },
    });
    const ms = Math.round(performance.now() - t0);

    const base = safeName(file.name.replace(/\.[^.]+$/, ''));
    const filename = `${base}.woff`;
    const name = family || base;
    const cut = 100 - (res.woffSize * 100) / res.origSize;

    current = { bytes: res.bytes, filename, family: name, css: cssSnippet(name, filename) };

    setState(
      `<span class="name">${escHtml(file.name)}</span> · ${escHtml(res.kind)}${escHtml(faceNote)} · 已转换`,
      'is-done',
    );
    setStats({
      src: size(res.origSize),
      out: size(res.woffSize),
      cut: cut >= 0 ? `−${cut.toFixed(1)}%` : `+${(-cut).toFixed(1)}%`,
      tables: String(res.numTables),
      kind: `${res.major}.${res.minor}`,
      ms: `${ms} ms`,
    });
    renderTables(res);

    el.dlBtn.disabled = false;
    el.cssActions.hidden = false;
    el.cssText.textContent = current.css;
    el.cssText.hidden = false;
    el.hint.textContent = `下载得到 ${filename} · WOFF 是网页用的容器，系统装字体请仍用原文件`;
    toast(`${filename} 已生成，${size(res.woffSize)}`);
  } catch (e) {
    setState(`<span class="name">${escHtml(file.name)}</span> · ${escHtml(e.message || String(e))}`, 'is-error');
    toast(e && e.message ? e.message : String(e), true);
    setStats({ src: '—', out: '—', cut: '—', tables: '—', kind: '—', ms: '—' });
    el.tableCard.hidden = true;
  } finally {
    busy = false;
    el.dlBtn.textContent = '下载 .woff';
  }
}

bindFilePicker({
  input: el.input,
  buttons: [el.fileBtn],
  dropZone: el.drop,
  onFile: handleFile,
});

el.dlBtn.addEventListener('click', () => {
  if (!current) return;
  downloadBlob(new Blob([current.bytes], { type: 'font/woff' }), current.filename);
});

el.copyBtn.addEventListener('click', () => {
  if (!current) return;
  copyText(current.css, () => toast('@font-face 已复制'), () => toast('复制失败，手动选中那段代码吧', true));
});

if (typeof CompressionStream === 'undefined') {
  toast('这个浏览器没有 CompressionStream，换 Chrome 80+ / Safari 16.4+ / Firefox 113+', true);
}