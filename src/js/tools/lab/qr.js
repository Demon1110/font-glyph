/**
 * 二维码：生成 + 识别
 *
 * 生成走 vendor/qrcode-generator（1.4.4），只借它算模块矩阵，
 * 落色、留白、导出 PNG / SVG 全部自己画——它自带的 createDataURL 只能黑白两色。
 *
 * 识别走 vendor/jsqr（1.4.0）：整张图丢进去，定位、纠错、解码都在本地。
 * 摄像头那条路是同一套：把视频帧画进 canvas，再喂给 jsQR。
 */

import { $, copyText, downloadBlob } from '../../core/dom.js';
import { createStore, localPersist } from '../../core/signal.js';
import { bindAll } from '../../core/bind.js';
import { decodeImage, makeCanvas, canvasBlob, toast } from './kit.js';

// 中文内容必须按 UTF-8 编码，否则 charCodeAt & 0xff 会把字截断
if (window.qrcode && qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
  qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
}

const store = createStore(
  { ec: 'M', size: 512, margin: 4, fg: '#1b1f27', bg: '#ffffff' },
  { persist: localPersist('lab:qr:v1'), version: 1 }
);

const canvas = $('qrCanvas');
const ctx = canvas.getContext('2d');
let qr = null;

/* ---------- 生成 ---------- */

function drawQr() {
  if (!qr) return;
  const n = qr.getModuleCount();
  const margin = store.get('margin');
  const total = n + margin * 2;
  // 每个码点取整数像素，避免缩放插值把边缘糊掉
  const cell = Math.max(1, Math.floor(store.get('size') / total));
  const px = cell * total;

  canvas.width = px;
  canvas.height = px;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = store.get('bg');
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = store.get('fg');
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
    }
  }
  $('qrNote').textContent = `${n} × ${n} 模块 · 实际输出 ${px} × ${px} px`;
}

function build() {
  const text = $('qrText').value.trim();
  if (!text) {
    qr = null;
    canvas.width = canvas.height = 256;
    ctx.fillStyle = '#f4f5f7';
    ctx.fillRect(0, 0, 256, 256);
    $('qrHint').textContent = '还没有内容';
    $('qrNote').textContent = '';
    return;
  }
  try {
    qr = qrcode(0, store.get('ec'));
    qr.addData(text, 'Byte');
    qr.make();
    $('qrHint').textContent = `${text.length} 个字符，已生成`;
    drawQr();
  } catch (e) {
    qr = null;
    $('qrHint').textContent = '内容太长，装不下这个容错等级';
    $('qrNote').textContent = '把容错降到 L，或者把内容拆短一些再试。';
    toast('内容超出二维码容量', true);
  }
}

/* ---------- 导出 ---------- */

$('pngBtn').addEventListener('click', async () => {
  if (!qr) { toast('先生成二维码', true); return; }
  const blob = await canvasBlob(canvas, 'image/png');
  downloadBlob(blob, 'qrcode.png');
});

$('svgBtn').addEventListener('click', () => {
  if (!qr) { toast('先生成二维码', true); return; }
  const n = qr.getModuleCount();
  const m = store.get('margin');
  const total = n + m * 2;
  // 所有码点合成一条 path：文件小，而且任意放大都不糊
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `shape-rendering="crispEdges" width="${total * 8}" height="${total * 8}">` +
    `<rect width="${total}" height="${total}" fill="${store.get('bg')}"/>` +
    `<path d="${d}" fill="${store.get('fg')}"/></svg>`;
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'qrcode.svg');
});

/* ---------- 识别 ---------- */

const scanCanvas = document.createElement('canvas');
const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

function decodeCanvas(c) {
  const w = c.width;
  const h = c.height;
  const data = scanCtx.getImageData(0, 0, w, h);
  return window.jsQR ? jsQR(data.data, w, h, { inversionAttempts: 'attemptBoth' }) : null;
}

function showResult(text) {
  const box = $('scanResult');
  box.hidden = false;
  box.innerHTML = `<div class="lab-result-k">识别结果</div><div class="lab-result-v">${escapeText(text)}</div>`;
  $('scanHint').textContent = `认出 ${text.length} 个字符`;
  $('copyBtn').disabled = false;
  $('copyBtn').onclick = () => copyText(text, () => toast('已复制'));
}

function escapeText(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

async function scanFile(file) {
  if (!file) return;
  $('scanHint').textContent = '识别中…';
  try {
    const img = await decodeImage(file);
    const cap = 1600;
    const k = Math.min(1, cap / Math.max(img.width, img.height));
    scanCanvas.width = Math.max(1, Math.round(img.width * k));
    scanCanvas.height = Math.max(1, Math.round(img.height * k));
    scanCtx.fillStyle = '#fff';
    scanCtx.fillRect(0, 0, scanCanvas.width, scanCanvas.height);
    scanCtx.drawImage(img, 0, 0, scanCanvas.width, scanCanvas.height);

    const code = decodeCanvas(scanCanvas);
    if (code) showResult(code.data);
    else {
      $('scanHint').textContent = '没认出二维码';
      toast('没找到二维码，换一张更清晰的图', true);
    }
  } catch (e) {
    $('scanHint').textContent = e.message || '识别失败';
    toast(e.message || '识别失败', true);
  }
}

const scanInput = $('scanInput');
const scanDrop = $('scanDrop');
scanDrop.addEventListener('click', () => scanInput.click());
scanInput.addEventListener('change', () => {
  scanFile(scanInput.files && scanInput.files[0]);
  scanInput.value = '';
});

scanDrop.addEventListener('dragover', (e) => { e.preventDefault(); scanDrop.classList.add('is-over'); });
scanDrop.addEventListener('dragleave', () => scanDrop.classList.remove('is-over'));
scanDrop.addEventListener('drop', (e) => {
  e.preventDefault();
  scanDrop.classList.remove('is-over');
  if (e.dataTransfer && e.dataTransfer.files[0]) scanFile(e.dataTransfer.files[0]);
});

document.addEventListener('paste', (e) => {
  const items = e.clipboardData ? e.clipboardData.items : [];
  for (const it of items) {
    if (it.type && it.type.startsWith('image/')) {
      scanFile(it.getAsFile());
      break;
    }
  }
});

/* ---------- 摄像头 ---------- */

let camStream = null;
let camTimer = 0;
const video = $('cam');

function stopCamera() {
  clearInterval(camTimer);
  camTimer = 0;
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null;
  video.hidden = true;
  $('camBtn').textContent = '开摄像头扫';
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('camHint').textContent = '这个浏览器不给摄像头权限入口，换 Chrome / Edge 试试。';
    return;
  }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
      audio: false
    });
  } catch (e) {
    $('camHint').textContent = `打不开摄像头：${e.message || e.name}。需要 https 或 localhost，并允许权限。`;
    return;
  }
  video.srcObject = camStream;
  video.hidden = false;
  await video.play().catch(() => {});
  $('camBtn').textContent = '关摄像头';
  $('camHint').textContent = '把二维码放进画面中央，认到就自动停。';

  camTimer = setInterval(() => {
    if (!video.videoWidth) return;
    const k = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
    scanCanvas.width = Math.round(video.videoWidth * k);
    scanCanvas.height = Math.round(video.videoHeight * k);
    scanCtx.drawImage(video, 0, 0, scanCanvas.width, scanCanvas.height);
    const code = decodeCanvas(scanCanvas);
    if (code) {
      showResult(code.data);
      toast('扫到了');
      stopCamera();
    }
  }, 320);
}

$('camBtn').addEventListener('click', () => {
  if (camStream) stopCamera();
  else startCamera();
});

window.addEventListener('pagehide', stopCamera);

/* ---------- 接线 ---------- */

let timer = 0;
$('qrText').addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(build, 220);
});

bindAll(document, store, {
  onChange(key) {
    // 容错等级会改变整个模块矩阵，得重新编码；其余只是重画
    if (key === 'ec') build();
    else if (qr) drawQr();
  }
});

build();