/**
 * 梗图生成器
 *
 * 画布就是原图尺寸（超过 2400 缩一下），导出时不做二次放大，
 * 所以导出的图跟进来时一样清晰。
 *
 * 折行规则：中文按字断，英文按词断，混排时各走各的。
 * 一行放不下就挤到下一行；整体超过画布高度的 45% 就自动缩字号，
 * 免得一行字把图糊满了。
 */

import { $ } from '../../core/dom.js';
import { createStore, localPersist } from '../../core/signal.js';
import { bindAll } from '../../core/bind.js';
import { decodeImage, fitBox, makeCanvas, saveCanvas, toast, imageError } from './kit.js';

const MAX_SIDE = 2400;

const FAMILY = {
  impact: '"Impact","Arial Black","Microsoft YaHei",sans-serif',
  hei: '"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif',
  song: '"SimSun","Songti SC","Noto Serif CJK SC",serif',
  kai: '"KaiTi","Kaiti SC","STKaiti",serif'
};

const store = createStore(
  {
    top: '', bottom: '', family: 'impact',
    size: 9, stroke: 9, fg: '#ffffff', strokeColor: '#111111',
    pad: 5, upper: true
  },
  { persist: localPersist('lab:meme:v1'), version: 1 }
);

const canvas = $('meme');
const ctx = canvas.getContext('2d');
let img = null;
let name = 'meme';

/* ---------- 文字排版 ---------- */

function tokenize(text) {
  // 汉字、中文标点单字成 token；连续的拉丁字母 / 数字 / 空格各自成 token
  return text.match(/[\u3400-\u4dbf\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]|[^\u3400-\u4dbf\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g) || [];
}

function wrap(text, maxW) {
  const lines = [];
  let line = '';
  for (const tk of tokenize(text)) {
    const next = line + tk;
    if (line && ctx.measureText(next).width > maxW) {
      lines.push(line.trimEnd());
      line = tk.trimStart();
    } else {
      line = next;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function drawBlock(text, fs, where) {
  if (!text) return;
  const st = store.get();
  const W = canvas.width;
  const H = canvas.height;
  const pad = Math.round(H * (st.pad / 100));
  const maxW = W - pad * 2;
  const lh = fs * 1.12;

  ctx.font = `700 ${fs}px ${FAMILY[st.family] || FAMILY.impact}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const lines = wrap(st.upper ? text.toUpperCase() : text, maxW);
  const blockH = lines.length * lh;
  const startY = where === 'top' ? pad : H - pad - blockH;

  ctx.strokeStyle = st.strokeColor;
  ctx.fillStyle = st.fg;
  ctx.lineWidth = Math.max(0, fs * (st.stroke / 100));

  lines.forEach((ln, i) => {
    const y = startY + i * lh;
    if (ctx.lineWidth > 0) ctx.strokeText(ln, W / 2, y + (lh - fs) / 2, maxW);
    ctx.fillText(ln, W / 2, y + (lh - fs) / 2, maxW);
  });
}

/* ---------- 渲染 ---------- */

function render() {
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  if (img) {
    ctx.drawImage(img, 0, 0, W, H);
  } else {
    ctx.fillStyle = '#f4f5f7';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#98a1b0';
    ctx.font = `600 ${Math.round(H * 0.035)}px ${FAMILY.hei}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('点「换一张图」选底图', W / 2, H / 2);
  }

  const st = store.get();
  const base = Math.round(H * (st.size / 100));

  // 字号自适应：两段文字加起来不超过画布高度的一半
  let fs = base;
  for (let guard = 0; guard < 12; guard++) {
    ctx.font = `700 ${fs}px ${FAMILY[st.family] || FAMILY.impact}`;
    const padPx = H * (st.pad / 100);
    const maxW = W - padPx * 2;
    const topLines = st.top ? wrap(st.upper ? st.top.toUpperCase() : st.top, maxW).length : 0;
    const botLines = st.bottom ? wrap(st.upper ? st.bottom.toUpperCase() : st.bottom, maxW).length : 0;
    const need = (topLines + botLines) * fs * 1.12;
    if (need <= H * 0.5 || fs <= 14) break;
    fs = Math.max(14, Math.round(fs * 0.9));
  }

  drawBlock(st.top, fs, 'top');
  drawBlock(st.bottom, fs, 'bottom');

  const hint = img ? `${name} · ${W}×${H}` : '空白底 · 900×600';
  $('memeHint').textContent = hint;
}

/* ---------- 载入底图 ---------- */

async function load(file) {
  const err = imageError(file);
  if (err) { toast(err, true); return; }
  try {
    const bitmap = await decodeImage(file);
    const { w, h } = fitBox(bitmap.width, bitmap.height, MAX_SIDE);
    // 底图先画到一张离屏画布，之后统一按目标尺寸取用
    const off = makeCanvas(w, h);
    off.getContext('2d').drawImage(bitmap, 0, 0, w, h);

    img = off;
    name = file.name.replace(/\.[^.]+$/, '') || 'meme';
    canvas.width = w;
    canvas.height = h;
    render();
    toast(`底图 ${w}×${h} 已就位`);
  } catch (e) {
    toast(e.message || '图片读取失败', true);
  }
}

/* ---------- 交互 ---------- */

const input = $('fileInput');
$('pickBtn').addEventListener('click', () => input.click());
input.addEventListener('change', () => {
  if (input.files && input.files[0]) load(input.files[0]);
  input.value = '';
});

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer && e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
});

document.addEventListener('paste', (e) => {
  const items = e.clipboardData ? e.clipboardData.items : [];
  for (const it of items) {
    if (it.type && it.type.startsWith('image/')) { load(it.getAsFile()); break; }
  }
});

$('clearBtn').addEventListener('click', () => {
  store.batch(() => {
    store.set('top', '');
    store.set('bottom', '');
  });
  $('topText').value = '';
  $('bottomText').value = '';
  render();
});

$('saveBtn').addEventListener('click', async () => {
  try {
    await saveCanvas(canvas, name + '-meme', 'image/png');
    toast('已导出');
  } catch (e) {
    toast(e.message || '导出失败', true);
  }
});

let raf = 0;
bindAll(document, store, {
  onChange() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(render);
  }
});

// 初始画布：没有底图时就是个 900×600 的白板
canvas.width = 900;
canvas.height = 600;
render();