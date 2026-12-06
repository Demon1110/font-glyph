/**
 * 图片压缩
 *
 * 一张图 = 一条记录。解码一次（createImageBitmap 留住原图），
 * 之后改格式 / 质量 / 最长边都只是拿原图重画一遍再编码，不重复读文件。
 *
 * 每条记录带一个「版本号」：连续拖动质量滑杆会同时发出多次编码，
 * 回调回来时如果版本已经变了就丢掉，避免旧结果覆盖新结果。
 */

import { $, escHtml, size, downloadBlob } from '../../core/dom.js';
import { createStore, localPersist } from '../../core/signal.js';
import { bindAll } from '../../core/bind.js';
import {
  decodeImage, fitBox, makeCanvas, canvasBlob, toast, imageError, supportsType
} from './kit.js';

const store = createStore(
  { format: 'webp', quality: 82, maxEdge: 0 },
  { persist: localPersist('lab:compress:v1'), version: 1 }
);

const listEl = $('list');
const items = [];
let seq = 0;

/* ---------- 格式可用性 ---------- */

const TYPE = { webp: 'image/webp', jpeg: 'image/jpeg', png: 'image/png' };

if (!supportsType('image/webp')) {
  const opt = document.querySelector('#fmtSel option[value="webp"]');
  if (opt) {
    opt.disabled = true;
    opt.textContent = 'WebP（这个浏览器不支持导出）';
  }
  if (store.get('format') === 'webp') store.set('format', 'jpeg');
}

/* ---------- 记录与渲染 ---------- */

function createRow(item) {
  const row = document.createElement('div');
  row.className = 'lab-row';
  row.innerHTML = `
    <div class="lab-thumb"><img alt="" src="${item.thumbUrl}"></div>
    <div class="lab-row-main">
      <div class="lab-row-name">${escHtml(item.name)}</div>
      <div class="lab-row-meta"><span data-meta>正在编码…</span></div>
      <div class="lab-bar"><i data-bar style="width:0%"></i></div>
    </div>
    <div class="lab-row-act">
      <button class="btn" type="button" data-dl disabled>下载</button>
      <button class="btn btn-ghost" type="button" data-rm>移除</button>
    </div>`;
  row.querySelector('[data-dl]').addEventListener('click', () => {
    if (item.blob) downloadBlob(item.blob, item.outName);
  });
  row.querySelector('[data-rm]').addEventListener('click', () => {
    const i = items.indexOf(item);
    if (i >= 0) items.splice(i, 1);
    URL.revokeObjectURL(item.thumbUrl);
    row.remove();
    summary();
  });
  item.el = {
    meta: row.querySelector('[data-meta]'),
    bar: row.querySelector('[data-bar]'),
    dl: row.querySelector('[data-dl]')
  };
  return row;
}

function paint(item) {
  const ext = store.get('format');
  const label = { webp: 'WebP', jpeg: 'JPG', png: 'PNG' }[ext];
  const ratio = item.outSize / item.inSize;
  const save = Math.max(0, Math.round((1 - ratio) * 100));
  const grew = item.outSize > item.inSize;
  item.outName = item.name.replace(/\.[^.]+$/, '') + '.' + (ext === 'jpeg' ? 'jpg' : ext);

  item.el.meta.innerHTML =
    `${item.ow}×${item.oh} · ${size(item.inSize)} → ` +
    `<b>${item.w}×${item.h} · ${size(item.outSize)}</b> ` +
    `<span class="lab-save${grew ? ' is-up' : ''}">${grew ? '+' : '−'}${Math.abs(save)}%</span>`;
  item.el.bar.style.width = `${Math.min(100, Math.round(ratio * 100))}%`;
  item.el.bar.classList.toggle('is-up', grew);
  item.el.dl.disabled = false;
  item.el.dl.textContent = '下载';
  summary();
}

function summary() {
  const done = items.filter((i) => i.blob);
  const inSum = done.reduce((n, i) => n + i.inSize, 0);
  const outSum = done.reduce((n, i) => n + i.outSize, 0);
  $('stIn').textContent = inSum ? size(inSum) : '—';
  $('stOut').textContent = outSum ? size(outSum) : '—';
  $('stSave').innerHTML = inSum
    ? `${Math.max(0, Math.round((1 - outSum / inSum) * 100))}<small>%</small>`
    : '—';
  $('countHint').textContent = items.length ? `${items.length} 张图片` : '还没有图片';
  $('allBtn').disabled = !done.length;
  $('clearBtn').disabled = !items.length;
}

/* ---------- 编码 ---------- */

async function encode(item) {
  const token = ++item.token;
  const { format, quality, maxEdge } = store.get();
  const { w, h } = fitBox(item.ow, item.oh, maxEdge);
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');

  // JPG 没有透明通道，直接画会在透明处留下黑底，先铺白
  if (format === 'jpeg') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(item.img, 0, 0, w, h);

  const blob = await canvasBlob(c, TYPE[format], format === 'png' ? undefined : quality / 100);
  if (token !== item.token) return;   // 期间设置又变了，这次结果作废

  item.blob = blob;
  item.outSize = blob.size;
  item.w = w;
  item.h = h;
  paint(item);
}

async function addFiles(files) {
  const list = [...files];
  if (!list.length) return;

  for (const file of list) {
    const err = imageError(file);
    if (err) { toast(`${file.name}：${err}`, true); continue; }

    const item = {
      id: ++seq,
      name: file.name,
      inSize: file.size,
      token: 0,
      thumbUrl: URL.createObjectURL(file)
    };
    items.push(item);
    const row = createRow(item);
    listEl.appendChild(row);
    summary();

    try {
      item.img = await decodeImage(file);
      item.ow = item.img.width;
      item.oh = item.img.height;
      await encode(item);
    } catch (e) {
      item.el.meta.innerHTML = `<span class="lab-err">${escHtml(e.message || '解码失败')}</span>`;
      item.el.bar.style.width = '0%';
    }
  }
}

/* ---------- 交互 ---------- */

const input = $('fileInput');
const drop = $('drop');

drop.addEventListener('click', () => input.click());
input.addEventListener('change', () => {
  addFiles(input.files);
  input.value = '';
});

drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('is-over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('is-over');
  if (e.dataTransfer) addFiles(e.dataTransfer.files);
});

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  if (drop.contains(e.target)) return;
  e.preventDefault();
  if (e.dataTransfer) addFiles(e.dataTransfer.files);
});

document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData ? e.clipboardData.files : [])];
  if (files.length) addFiles(files);
});

$('allBtn').addEventListener('click', () => {
  const done = items.filter((i) => i.blob);
  done.forEach((item, i) => setTimeout(() => downloadBlob(item.blob, item.outName), i * 320));
  if (done.length > 1) toast(`开始下载 ${done.length} 个文件`);
});

$('clearBtn').addEventListener('click', () => {
  for (const item of items) URL.revokeObjectURL(item.thumbUrl);
  items.length = 0;
  listEl.innerHTML = '';
  summary();
});

/* ---------- 设置变化：全部重编码 ---------- */

let timer = 0;
bindAll(document, store, {
  onChange(key) {
    if (key === 'format') {
      $('tip').textContent = store.get('format') === 'png'
        ? 'PNG 是无损格式，质量滑杆不起作用；想变小只能调最长边或换 WebP。'
        : store.get('format') === 'jpeg'
          ? 'JPG 会丢掉透明通道，透明处填白；照片类素材用它兼容性最好。'
          : '质量 82 是 WebP 的甜点，再高体积涨得快、肉眼几乎看不出。';
    }
    clearTimeout(timer);
    timer = setTimeout(() => items.forEach((i) => i.img && encode(i)), 160);
  }
});

summary();