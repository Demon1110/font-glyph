/**
 * 字体风格雷达
 *
 * 指标怎么来的（都是 core/font-profile.js 里算的，这里只管画）：
 *   笔画粗细  32×32 格子上按行 / 按列量连续墨迹长度，取平均，除以字身高度
 *   墨量密度  墨迹像素占字身框的比例
 *   横竖反差  竖笔厚度与横笔厚度的相对差；宋体大、黑体小
 *   方直度    轮廓里直线段长度占直线 + 曲线的比例；黑体高、楷行草低
 *   字面率    字形外接框面积 / em²
 *   重心高度  墨迹质心在字身框里的相对高度
 *
 * 六个指标各自归一到 0–100（区间是拿几十款字体实测标出来的），再按比例画在六边形上，
 * 形状本身就是判词：瘦高偏上是楷，均匀饱满是黑，两头尖中间细是宋。
 */

import {
  loadLibrary, fillLibrary, findFont, fetchBuffer, makeFont, readUpload,
  readLocalFont, openLocalFontPicker, esc, toast
} from './font-source.js';
import { styleMetrics, METRIC_LABELS } from '../core/font-profile.js';
import { SITE_ROOT } from '../core/paths.js';
import { $, copyText } from '../core/dom.js';

const state = {
  a: null,        // { label, m }
  b: null,
  lib: null
};

const el = {
  libSelect: $('libSelect'),
  fileInput: $('fileInput'),
  cmpFileInput: $('cmpFileInput'),
  localBtn: $('localBtn'),
  fileBtn: $('fileBtn'),
  clearBtn: $('clearBtn'),
  srcState: $('srcState'),
  drop: $('dropZone'),
  metricCard: $('metricCard'),
  metricHint: $('metricHint'),
  metricList: $('metricList'),
  sentence: $('sentence'),
  cmpCard: $('cmpCard'),
  cmpState: $('cmpState'),
  cmpLocalBtn: $('cmpLocalBtn'),
  cmpFileBtn: $('cmpFileBtn'),
  cmpClear: $('cmpClear'),
  cmpDiff: $('cmpDiff'),
  radar: $('radar'),
  radarHint: $('radarHint'),
  legend: $('legend'),
  copyBtn: $('copyBtn')
};

/* ---------- 选字体 ---------- */

async function pickFromLibrary(value) {
  if (!value) return null;
  const meta = findFont(state.lib, value);
  if (!meta) throw new Error('字体库里找不到这一款');
  // 先走 CDN，失败退回站内 fonts/，本地开发时也能跑
  const urls = [meta.path, `${SITE_ROOT}fonts/${encodeURI(meta.file)}`];
  let lastErr = null;
  for (const url of urls) {
    try {
      const buf = await fetchBuffer(url, null);
      return await makeFont(buf, meta.name, '内置字体库');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('下载失败');
}

function compute(res) {
  const m = styleMetrics(res.font);
  if (!m) throw new Error('样字全缺，算不出指标（中文常用字太少）');
  return { label: res.label, sub: res.sub, m };
}

async function setA(res) {
  try {
    const a = compute(res);
    state.a = a;
    el.srcState.classList.add('is-done');
    el.srcState.innerHTML = `<span class="name">${esc(a.label)}</span> <span class="hint">${esc(a.sub || '')}</span>`;
    el.clearBtn.hidden = false;
    el.metricCard.hidden = false;
    el.cmpCard.hidden = false;
    render();
  } catch (e) {
    el.srcState.classList.add('is-error');
    el.srcState.textContent = e.message;
  }
}

async function setB(res) {
  try {
    state.b = compute(res);
    el.cmpState.classList.add('is-done');
    el.cmpState.innerHTML = `<span class="name">${esc(state.b.label)}</span>`;
    el.cmpClear.hidden = false;
    render();
  } catch (e) {
    el.cmpState.classList.add('is-error');
    el.cmpState.textContent = e.message;
  }
}

/* ---------- 渲染 ---------- */

function render() {
  if (!state.a) return;
  const a = state.a.m;
  el.metricHint.textContent = `${a.samples} 个样字 · 指标 0–100`;
  el.metricList.innerHTML = METRIC_LABELS.map(({ key, name }) => {
    const v = a.score[key];
    const raw = a.raw[key];
    const b = state.b ? state.b.m.score[key] : null;
    return `<div class="kv-metric">
      <div class="kv-metric-head"><span>${name}</span><b>${v}</b><span class="kv-word">${esc(a.words[key])}</span></div>
      <div class="meter"><i style="width:${v}%"></i></div>
      ${b == null ? '' : `<div class="kv-metric-b"><span class="kv-dot b"></span>${b}
        <span class="kv-delta">${b - v > 0 ? '+' : ''}${b - v}</span></div>`}
      <div class="kv-raw">原始值 ${raw.toFixed(3)}</div>
    </div>`;
  }).join('');

  const w = a.words;
  el.sentence.className = 'verdict is-ok';
  el.sentence.innerHTML = `<b>${esc(state.a.label)}</b>：${esc(w.weight)}笔画、${esc(w.density)}、
    ${esc(w.contrast)}、${esc(w.straight)}、${esc(w.coverage)}、${esc(w.centroid)}。
    <span class="hint">${styleGuess(a)}</span>`;

  if (state.b) {
    const pairs = METRIC_LABELS
      .map(({ key, name }) => ({ name, d: state.b.m.score[key] - a.score[key] }))
      .sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
    el.cmpDiff.innerHTML = `<div class="cmp-title">差得最远的三项</div>` + pairs.slice(0, 3).map((p) =>
      `<div class="cmp-row">${p.name}<span class="kv-delta">${p.d > 0 ? '+' : ''}${p.d}</span>
       <span class="hint">${p.d > 0 ? esc(state.b.label) + ' 更高' : esc(state.a.label) + ' 更高'}</span></div>`
    ).join('');
  } else {
    el.cmpDiff.innerHTML = '';
  }

  drawRadar();
  el.legend.innerHTML = `<span class="kv-dot a"></span>${esc(state.a.label)}`
    + (state.b ? `<span class="kv-dot b"></span>${esc(state.b.label)}` : '');
}

/** 依据指标猜风格取向，只作提示，不作结论 */
function styleGuess(m) {
  const s = m.score;
  if (s.straight >= 70 && s.contrast >= 45) return '像是宋体一路：横细竖粗、起收有装饰';
  if (s.straight >= 65 && s.contrast < 30) return '像是黑体一路：笔画均匀、骨架方正';
  if (s.straight < 30 && s.contrast < 25) return '像是楷体或行草：笔形圆转、粗细匀';
  if (s.coverage < 40 && s.contrast > 50) return '像是篆书：字形瘦长、线条盘绕';
  if (s.weight >= 80) return '偏粗黑，做标题比做正文合适';
  if (s.weight <= 30) return '极细一路，大字号才看得清';
  return '特征居中，属于中性款';
}

const COLORS = { a: '#4c5cf5', b: '#ea7a10' };

function drawRadar() {
  const cv = el.radar;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = 360;
  if (cv.width !== size * dpr) {
    cv.width = size * dpr;
    cv.height = size * dpr;
  }
  cv.style.width = size + 'px';
  cv.style.height = size + 'px';
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2 + 4;
  const R = size * 0.32;
  const n = METRIC_LABELS.length;

  // 网格：四圈 + 六根轴
  ctx.strokeStyle = '#e2e6f0';
  ctx.lineWidth = 1;
  for (let ring = 1; ring <= 4; ring++) {
    const r = (R * ring) / 4;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      const x = cx + Math.cos(ang) * r;
      const y = cy + Math.sin(ang) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  for (let i = 0; i < n; i++) {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
    ctx.stroke();
  }

  // 轴标签
  ctx.font = '12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#5b6478';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < n; i++) {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const x = cx + Math.cos(ang) * (R + 26);
    const y = cy + Math.sin(ang) * (R + 22);
    ctx.fillText(METRIC_LABELS[i].name, x, y);
  }

  const poly = (score, color, fill) => {
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      const r = (R * Math.max(4, score[METRIC_LABELS[i].key])) / 100;
      const x = cx + Math.cos(ang) * r;
      const y = cy + Math.sin(ang) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  };

  if (state.b) poly(state.b.m.score, COLORS.b, 'rgba(234,122,16,0.10)');
  poly(state.a.m.score, COLORS.a, 'rgba(76,92,245,0.14)');
  el.radarHint.textContent = '外圈 100，内圈 25';
}

/* ---------- 复制 ---------- */

el.copyBtn.addEventListener('click', () => {
  if (!state.a) return;
  const out = {
    font: state.a.label,
    metrics: Object.fromEntries(METRIC_LABELS.map(({ key, name }) => [name, {
      score: state.a.m.score[key],
      raw: Math.round(state.a.m.raw[key] * 1000) / 1000,
      word: state.a.m.words[key]
    }])),
    samples: state.a.m.samples
  };
  if (state.b) out.compare = state.b.label;
  copyText(JSON.stringify(out, null, 2), () => toast('指标 JSON 已复制'), () => toast('复制失败', true));
});

/* ---------- 事件 ---------- */

el.fileBtn.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', async () => {
  const f = el.fileInput.files && el.fileInput.files[0];
  el.fileInput.value = '';
  if (!f) return;
  try { setA(await readUpload(f)); } catch (e) {
    el.srcState.classList.add('is-error');
    el.srcState.textContent = e.message;
  }
});

el.localBtn.addEventListener('click', async () => {
  try {
    const f = await openLocalFontPicker();
    if (f) setA(await readLocalFont(f));
  } catch (e) { el.srcState.textContent = e.message; el.srcState.classList.add('is-error'); }
});

el.clearBtn.addEventListener('click', () => {
  state.a = null;
  el.metricCard.hidden = true;
  el.cmpCard.hidden = true;
  el.clearBtn.hidden = true;
  el.srcState.classList.remove('is-done');
  el.srcState.textContent = '还没选字体';
  el.radar.getContext('2d').clearRect(0, 0, 360, 360);
  el.legend.innerHTML = '';
});

el.libSelect.addEventListener('change', async (e) => {
  const v = e.target.value;
  if (!v) return;
  el.srcState.textContent = '正在读字体…';
  try { await setA(await pickFromLibrary(v)); } catch (err) { el.srcState.textContent = err.message; }
});

el.cmpFileBtn.addEventListener('click', () => el.cmpFileInput.click());
el.cmpFileInput.addEventListener('change', async () => {
  const f = el.cmpFileInput.files && el.cmpFileInput.files[0];
  el.cmpFileInput.value = '';
  if (!f) return;
  try { setB(await readUpload(f)); } catch (e) { el.cmpState.textContent = e.message; }
});
el.cmpLocalBtn.addEventListener('click', async () => {
  try {
    const f = await openLocalFontPicker();
    if (f) setB(await readLocalFont(f));
  } catch (e) { el.cmpState.textContent = e.message; }
});
el.cmpClear.addEventListener('click', () => {
  state.b = null;
  el.cmpState.classList.remove('is-done');
  el.cmpState.textContent = '没选对比字体';
  el.cmpClear.hidden = true;
  render();
});

el.drop.addEventListener('click', () => el.fileBtn.click());
el.drop.addEventListener('dragover', (e) => { e.preventDefault(); el.drop.classList.add('is-over'); });
el.drop.addEventListener('dragleave', () => el.drop.classList.remove('is-over'));
el.drop.addEventListener('drop', async (e) => {
  e.preventDefault();
  el.drop.classList.remove('is-over');
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) { try { setA(await readUpload(file)); } catch (err) { el.srcState.textContent = err.message; } }
});

(async () => {
  try {
    state.lib = await loadLibrary();
    fillLibrary(el.libSelect, state.lib);
  } catch (e) { /* 没网也能用上传 */ }
})();