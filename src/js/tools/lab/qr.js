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
  { ec: 'M', size: 512, margin: 4, fg: '#1b1f27', bg: '#ffffff', kind: 'text', dot: 'square', logoScale: 0.2 },
  { persist: localPersist('lab:qr:v1'), version: 2 }
);

const canvas = $('qrCanvas');
const ctx = canvas.getContext('2d');
let qr = null;
let logoImg = null;      // 画布上用的位图
let logoUrl = '';        // SVG 里内嵌的 data URL

/* ---------- 内容模板 ---------- */

/** Wi-Fi 的载荷格式里 \ ; , : " 都要转义，否则密码里带分号就会截断 */
function escWifi(s) {
  return String(s || '').replace(/([\\;,:"])/g, '\\$1');
}

function val(id) {
  const el = $(id);
  return el ? el.value.trim() : '';
}

/** 按当前内容类型拼出二维码要装的那串字符 */
function composeText() {
  const kind = store.get('kind');
  if (kind === 'wifi') {
    const ssid = val('wifiSsid');
    if (!ssid) return '';
    const enc = $('wifiEnc').value;
    if (enc === 'nopass') return `WIFI:T:nopass;S:${escWifi(ssid)};;`;
    return `WIFI:T:${enc};S:${escWifi(ssid)};P:${escWifi(val('wifiPass'))};;`;
  }
  if (kind === 'vcard') {
    const name = val('vName');
    const tel = val('vTel');
    const org = val('vOrg');
    const mail = val('vMail');
    if (!name && !tel && !org && !mail) return '';
    const rows = ['BEGIN:VCARD', 'VERSION:3.0'];
    if (name) rows.push(`N:${name}`, `FN:${name}`);
    if (org) rows.push(`ORG:${org}`);
    if (tel) rows.push(`TEL;TYPE=CELL:${tel}`);
    if (mail) rows.push(`EMAIL:${mail}`);
    rows.push('END:VCARD');
    return rows.join('\n');
  }
  if (kind === 'tel') {
    const num = val('telNum');
    return num ? `tel:${num.replace(/\s+/g, '')}` : '';
  }
  if (kind === 'sms') {
    const num = val('smsNum');
    if (!num) return '';
    return `SMSTO:${num}:${val('smsMsg')}`;
  }
  if (kind === 'geo') {
    const lat = Number(val('geoLat'));
    const lng = Number(val('geoLng'));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!val('geoLat') && !val('geoLng'))) return '';
    return `geo:${lat},${lng}`;
  }
  return $('qrText').value;
}

/** 模板类内容由表单拼出来，文本类直接读输入框 */
function syncText() {
  const kind = store.get('kind');
  const ta = $('qrText');
  ta.readOnly = kind !== 'text';
  ta.classList.toggle('is-readonly', kind !== 'text');
  if (kind !== 'text') ta.value = composeText();
}

function showPanels() {
  const kind = store.get('kind');
  document.querySelectorAll('.lab-qr-panel').forEach((box) => {
    box.hidden = box.dataset.kind !== kind;
  });
  // 非文本类型时输入框变成只读的载荷预览，内容由上面的字段拼出来
  syncText();
}

/* ---------- 生成 ---------- */

function roundRect(x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawLogo(px) {
  if (!logoImg) return;
  const size = px * store.get('logoScale');
  const pad = Math.max(2, size * 0.14);
  const x = (px - size) / 2;
  const y = (px - size) / 2;
  ctx.beginPath();
  roundRect(x - pad, y - pad, size + pad * 2, size + pad * 2, size * 0.16);
  ctx.fillStyle = store.get('bg');
  ctx.fill();
  const k = Math.min(size / logoImg.width, size / logoImg.height);
  const w = logoImg.width * k;
  const h = logoImg.height * k;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(logoImg, x + (size - w) / 2, y + (size - h) / 2, w, h);
  ctx.imageSmoothingEnabled = false;
}

/**
 * 三个角上的定位图案必须保持方块：扫码器先靠它找码，
 * 一旦变成圆点，连自家的 jsQR 都定位不到。所以圆点 / 圆角只作用在数据区。
 */
function inFinder(r, c, n) {
  return (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
}

function drawQr() {
  if (!qr) return;
  const n = qr.getModuleCount();
  const margin = store.get('margin');
  const total = n + margin * 2;
  // 每个码点取整数像素，避免缩放插值把边缘糊掉
  const cell = Math.max(1, Math.floor(store.get('size') / total));
  const px = cell * total;
  const shape = store.get('dot');

  canvas.width = px;
  canvas.height = px;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = store.get('bg');
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = store.get('fg');
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      const x = (c + margin) * cell;
      const y = (r + margin) * cell;
      if (shape === 'dot' && !inFinder(r, c, n)) {
        ctx.beginPath();
        ctx.arc(x + cell / 2, y + cell / 2, cell * 0.48, 0, Math.PI * 2);
        ctx.fill();
      } else if (shape === 'round' && !inFinder(r, c, n)) {
        roundRect(x, y, cell, cell, cell * 0.32);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, cell, cell);
      }
    }
  }
  drawLogo(px);
  $('qrNote').textContent = `${n} × ${n} 模块 · 实际输出 ${px} × ${px} px`;
}

function build() {
  const text = $('qrText').value.trim();
  if (!text) {
    qr = null;
    canvas.width = canvas.height = 256;
    ctx.fillStyle = '#f4f5f7';
    ctx.fillRect(0, 0, 256, 256);
    $('qrHint').textContent = store.get('kind') === 'text' ? '还没有内容' : '填完上面的字段就出图';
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
  const shape = store.get('dot');

  let markup = '';
  if (shape === 'dot' || shape === 'round') {
    // 圆点和圆角没法用一条矩形 path 表达，逐个画；三个定位角保持方块
    const cells = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!qr.isDark(r, c)) continue;
        if (inFinder(r, c, n)) {
          cells.push(`<rect x="${c + m}" y="${r + m}" width="1" height="1"/>`);
        } else if (shape === 'dot') {
          cells.push(`<circle cx="${c + m + 0.5}" cy="${r + m + 0.5}" r="0.48"/>`);
        } else {
          cells.push(`<rect x="${c + m}" y="${r + m}" width="1" height="1" rx="0.32"/>`);
        }
      }
    }
    markup = `<g fill="${store.get('fg')}">${cells.join('')}</g>`;
  } else {
    // 方块全部合成一条 path：文件小，而且任意放大都不糊
    let d = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
      }
    }
    markup = `<path d="${d}" fill="${store.get('fg')}"/>`;
  }

  let logo = '';
  if (logoImg && logoUrl) {
    const size = total * store.get('logoScale');
    const pad = size * 0.14;
    const x = (total - size) / 2;
    const y = (total - size) / 2;
    const k = Math.min(size / logoImg.width, size / logoImg.height);
    const w = logoImg.width * k;
    const h = logoImg.height * k;
    logo =
      `<rect x="${x - pad}" y="${y - pad}" width="${size + pad * 2}" height="${size + pad * 2}" rx="${size * 0.16}" fill="${store.get('bg')}"/>` +
      `<image href="${logoUrl}" x="${x + (size - w) / 2}" y="${y + (size - h) / 2}" width="${w}" height="${h}"/>`;
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `shape-rendering="crispEdges" width="${total * 8}" height="${total * 8}">` +
    `<rect width="${total}" height="${total}" fill="${store.get('bg')}"/>` +
    markup + logo + '</svg>';
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'qrcode.svg');
});

/* ---------- 中心 Logo ---------- */

$('logoBtn').addEventListener('click', () => $('logoInput').click());

$('logoInput').addEventListener('change', () => {
  const file = $('logoInput').files && $('logoInput').files[0];
  $('logoInput').value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    logoUrl = String(reader.result || '');
    const img = new Image();
    img.onload = () => {
      logoImg = img;
      // 贴了 Logo 就得靠纠错把遮挡补回来，没到 H 直接提上去
      if (store.get('ec') !== 'H') {
        store.set('ec', 'H');
        toast('已把容错提到 H，Logo 才不会把码点遮坏');
      }
      $('logoClear').hidden = false;
      build();
    };
    img.onerror = () => toast('这张图片读不出来，换一张试试', true);
    img.src = logoUrl;
  };
  reader.readAsDataURL(file);
});

$('logoClear').addEventListener('click', () => {
  logoImg = null;
  logoUrl = '';
  $('logoClear').hidden = true;
  if (qr) drawQr();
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
  const trimmed = String(text).trim();
  const isUrl = /^(https?:\/\/|www\.)\S+$/i.test(trimmed);
  const body = isUrl
    ? `<a class="lab-result-link" href="${escapeText(trimmed.replace(/^www\./i, 'https://www.'))}" target="_blank" rel="noopener noreferrer">${escapeText(trimmed)}</a>`
    : escapeText(trimmed);
  box.innerHTML = `<div class="lab-result-k">识别结果</div><div class="lab-result-v">${body}</div>`;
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
    const maxSide = Math.max(img.width, img.height);
    let k = Math.min(1, cap / maxSide);
    // 小图先放大再解：几十像素的码点直接喂给 jsQR 基本认不出来
    if (maxSide < 320) k = Math.min(3, 320 / maxSide);
    scanCanvas.width = Math.max(1, Math.round(img.width * k));
    scanCanvas.height = Math.max(1, Math.round(img.height * k));
    scanCtx.imageSmoothingEnabled = k !== 1;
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
  if (store.get('kind') !== 'text') return;
  clearTimeout(timer);
  timer = setTimeout(build, 220);
});

// 模板里的字段改动 → 重新拼内容 → 重新出图
document.querySelectorAll('.lab-qr-panel input, .lab-qr-panel select').forEach((el) => {
  el.addEventListener('input', () => {
    syncText();
    clearTimeout(timer);
    timer = setTimeout(build, 120);
  });
  el.addEventListener('change', () => {
    syncText();
    build();
  });
});

bindAll(document, store, {
  onChange(key) {
    if (key === 'kind') {
      showPanels();
      build();
      return;
    }
    // 容错等级会改变整个模块矩阵，得重新编码；其余只是重画
    if (key === 'ec') build();
    else if (qr) drawQr();
  }
});

showPanels();
build();
