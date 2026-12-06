/**
 * 看字形猜字
 *
 * 谜面怎么来：把字用 canvas 画在一个 360×360 的离屏画布上，按墨迹外接框切成 6×6 块，
 * 记录哪几块有墨。只画「已掀开」的那几块，剩下的留白——比做马赛克简单，也比纯遮罩好看。
 *
 * 每猜错一次多掀 5 块，五次没中就公布答案。
 * 提示走站内字典的按片加载（data/dict/xx.json），一个字只拉一片，不预载整本。
 */

import { gb2312Chars } from '../core/gb2312.js';
import { DictStore } from '../core/dict.js';
import { $, escHtml, copyText, toast } from '../core/dom.js';
import { createStore, localPersist } from '../core/signal.js';
import { bindAll } from '../core/bind.js';

const SIZE = 360;
const CELLS = 6;
const MAX_ROUND = 5;
const STEP = 5;          // 每次猜错多揭开的块数
const START = 5;         // 一开始就露出来的块数

const dict = new DictStore();

const state = {
  answer: '',
  entry: null,
  canvasReady: false,
  cellBoxes: [],        // [{x,y,w,h,hasInk}]
  revealOrder: [],      // 有墨的格子顺序（打乱）
  revealed: START,
  round: 1,
  over: false,
  pool: [],
  stats: { win: 0, lose: 0, streak: 0 }
};

const el = {
  stage: $('stage'),
  dots: $('dots'),
  hints: $('hints'),
  answer: $('answer'),
  submitBtn: $('submitBtn'),
  verdict: $('verdict'),
  againBtn: $('againBtn'),
  shareBtn: $('shareBtn'),
  gameHint: $('gameHint'),
  roundHint: $('roundHint'),
  answerHint: $('answerHint'),
  familySel: $('familySel'),
  stWin: $('stWin'),
  stLose: $('stLose'),
  stStreak: $('stStreak')
};

/** 谜面书体：只有一个配置项，选过就记住，省得每局都挑一遍 */
const cfg = createStore({ family: el.familySel.options[0].value },
  { persist: localPersist('guess:settings'), version: 1 });

const off = document.createElement('canvas');
off.width = SIZE;
off.height = SIZE;
const offCtx = off.getContext('2d', { willReadFrequently: true });

/* ---------- 统计 ---------- */

function loadStats() {
  try {
    const raw = localStorage.getItem('fontglyph-guess');
    if (raw) Object.assign(state.stats, JSON.parse(raw));
  } catch (e) { /* 隐私模式读不到就算了 */ }
  paintStats();
}

function paintStats() {
  el.stWin.textContent = String(state.stats.win);
  el.stLose.textContent = String(state.stats.lose);
  el.stStreak.textContent = String(state.stats.streak);
}

function saveStats() {
  try { localStorage.setItem('fontglyph-guess', JSON.stringify(state.stats)); } catch (e) { /* 忽略 */ }
  paintStats();
}

/* ---------- 出题 ---------- */

function family() {
  return cfg.get('family') || 'sans-serif';
}

/** 把字画到离屏画布，返回墨迹像素数 */
function paintGlyph(ch) {
  offCtx.setTransform(1, 0, 0, 1, 0, 0);
  offCtx.fillStyle = '#ffffff';
  offCtx.fillRect(0, 0, SIZE, SIZE);
  offCtx.fillStyle = '#15181f';
  offCtx.font = `280px ${family()}`;
  offCtx.textAlign = 'center';
  offCtx.textBaseline = 'middle';
  offCtx.fillText(ch, SIZE / 2, SIZE / 2 + 8);
  const data = offCtx.getImageData(0, 0, SIZE, SIZE).data;
  let ink = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] < 128) ink++;
  return ink;
}

/** 按墨迹外接框切成 6×6，记录每块有没有墨 */
function sliceCells() {
  const data = offCtx.getImageData(0, 0, SIZE, SIZE).data;
  let x0 = SIZE, y0 = SIZE, x1 = -1, y1 = -1;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (data[(y * SIZE + x) * 4] < 128) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return [];
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(SIZE - 1, x1 + pad); y1 = Math.min(SIZE - 1, y1 + pad);
  const bw = (x1 - x0 + 1) / CELLS;
  const bh = (y1 - y0 + 1) / CELLS;

  const cells = [];
  for (let cy = 0; cy < CELLS; cy++) {
    for (let cx = 0; cx < CELLS; cx++) {
      const sx = Math.round(x0 + cx * bw);
      const sy = Math.round(y0 + cy * bh);
      const ex = Math.round(x0 + (cx + 1) * bw);
      const ey = Math.round(y0 + (cy + 1) * bh);
      let ink = 0;
      for (let y = sy; y < ey; y += 2) {
        for (let x = sx; x < ex; x += 2) {
          if (data[(y * SIZE + x) * 4] < 128) ink++;
        }
      }
      cells.push({ x: sx, y: sy, w: ex - sx, h: ey - sy, hasInk: ink > 2 });
    }
  }
  return cells;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickAnswer() {
  if (!state.pool.length) state.pool = gb2312Chars(1);
  const pool = state.pool;
  for (let tries = 0; tries < 40; tries++) {
    const ch = pool[Math.floor(Math.random() * pool.length)];
    if (!ch) continue;
    if (ch === state.answer) continue;
    if (paintGlyph(ch) < 900) continue;      // 字体里没这个字，换一个
    const cells = sliceCells();
    const inked = cells.filter((c) => c.hasInk);
    if (inked.length < 8) continue;           // 笔画太少，遮起来没意思
    state.answer = ch;
    state.cellBoxes = cells;
    state.revealOrder = shuffle(inked);
    return true;
  }
  return false;
}

/* ---------- 画 ---------- */

function draw() {
  const ctx = el.stage.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (el.stage.width !== SIZE * dpr) {
    el.stage.width = SIZE * dpr;
    el.stage.height = SIZE * dpr;
  }
  el.stage.style.width = SIZE + 'px';
  el.stage.style.height = SIZE + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SIZE, SIZE);

  const show = state.over ? state.revealOrder.length : Math.min(state.revealed, state.revealOrder.length);
  for (let i = 0; i < show; i++) {
    const cell = state.revealOrder[i];
    ctx.drawImage(off, cell.x, cell.y, cell.w, cell.h, cell.x, cell.y, cell.w, cell.h);
  }

  // 未揭开的块描一条极淡的虚线，让人知道「这里还有东西」
  if (!state.over) {
    ctx.save();
    ctx.strokeStyle = 'rgba(120,130,160,0.16)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    for (const cell of state.cellBoxes) {
      if (state.revealOrder.indexOf(cell) < show) continue;
      ctx.strokeRect(cell.x + 0.5, cell.y + 0.5, cell.w - 1, cell.h - 1);
    }
    ctx.restore();
  }
}

/* ---------- 回合流程 ---------- */

function newRound() {
  state.round = 1;
  state.over = false;
  state.revealed = START;
  state.entry = null;
  el.verdict.hidden = true;
  el.answer.value = '';
  el.answer.disabled = false;
  el.submitBtn.disabled = false;
  renderHints(0);
  paintDots();

  if (!pickAnswer()) {
    el.gameHint.textContent = '这台机器上没有可用的中文字体，换书体试试';
    return;
  }
  draw();
  el.roundHint.textContent = `第 1 / ${MAX_ROUND} 次`;
  el.answerHint.textContent = '一次猜一个字';
  el.gameHint.textContent = '';
  el.answer.focus();

  // 字典按片加载，拿到后备用（拿不到也不影响玩）
  dict.entry(state.answer.codePointAt(0)).then((res) => {
    state.entry = res ? res.entry : null;
    renderHints(wrongCount());
  }).catch(() => {});
}

function wrongCount() {
  return state.round - 1;
}

function paintDots() {
  let html = '';
  for (let i = 1; i <= MAX_ROUND; i++) {
    const cls = i < state.round || state.over ? 'is-used' : i === state.round ? 'is-now' : '';
    html += `<span class="guess-dot ${cls}"></span>`;
  }
  el.dots.innerHTML = html;
}

function renderHints(wrong) {
  const e = state.entry;
  const p0 = e && e.p ? String(e.p).trim()[0].toUpperCase() : '?';
  const items = [
    { label: '部首', value: e ? (e.r || '—') : '—', at: 1 },
    { label: '拼音首字母', value: p0, at: 2 },
    { label: '笔画数', value: e ? (e.s ? `${e.s} 画` : '—') : '—', at: 3 }
  ];
  el.hints.innerHTML = items.map((it) => {
    const open = wrong >= it.at || state.over;
    return `<span class="guess-hint${open ? '' : ' is-locked'}">${
      open ? `${it.label} · <b>${escHtml(it.value)}</b>` : `${it.label} · 猜错 ${it.at} 次后给`
    }</span>`;
  }).join('');
}

function submit() {
  if (state.over) return;
  const guess = (el.answer.value || '').trim();
  if (!guess) return;
  const ch = [...guess][0];
  el.answer.value = '';

  if (ch === state.answer) {
    state.over = true;
    state.stats.win++;
    state.stats.streak++;
    saveStats();
    draw();
    paintDots();
    renderHints(MAX_ROUND);
    const e = state.entry;
    el.verdict.hidden = false;
    el.verdict.className = 'verdict is-ok';
    el.verdict.innerHTML = `<b>对了，是「${escHtml(state.answer)}」</b>
      <span class="hint">第 ${state.round} 次猜中${e && e.p ? ` · 读作 ${escHtml(e.p)}` : ''}${e && e.s ? ` · ${escHtml(e.s)} 画` : ''}</span>`;
    el.answer.disabled = true;
    el.submitBtn.disabled = true;
    el.answerHint.textContent = '这局结束了，点右边「换一个」继续';
    el.gameHint.textContent = `连击 ${state.stats.streak}`;
    return;
  }

  // 猜错：多掀一块，够五次就公布
  state.revealed = Math.min(state.revealOrder.length, state.revealed + STEP);
  state.round++;
  if (state.round > MAX_ROUND) {
    state.over = true;
    state.stats.lose++;
    state.stats.streak = 0;
    saveStats();
    draw();
    paintDots();
    renderHints(MAX_ROUND);
    const e = state.entry;
    el.verdict.hidden = false;
    el.verdict.className = 'verdict is-warn';
    el.verdict.innerHTML = `<b>五次没中，答案是「${escHtml(state.answer)}」</b>
      <span class="hint">${e && e.p ? `读作 ${escHtml(e.p)}` : ''}${e && e.e ? ` · ${escHtml(shortGloss(e.e))}` : ''}</span>`;
    el.answer.disabled = true;
    el.submitBtn.disabled = true;
    el.answerHint.textContent = '点「换一个」再来';
    return;
  }

  draw();
  paintDots();
  renderHints(state.round - 1);
  el.roundHint.textContent = `第 ${state.round} / ${MAX_ROUND} 次`;
  el.verdict.hidden = false;
  el.verdict.className = 'verdict is-warn';
  el.verdict.innerHTML = `不是「${escHtml(ch)}」，再想想 <span class="hint">又多露了 ${STEP} 块</span>`;
  el.answer.focus();
}

/** 释义太长，截到第一个句号 / 24 字 */
function shortGloss(text) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  const cut = s.split(/[。；;\n]/)[0];
  return cut.length > 26 ? cut.slice(0, 26) + '…' : cut;
}

/* ---------- 事件 ---------- */

el.submitBtn.addEventListener('click', submit);
el.answer.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submit(); }
});
el.againBtn.addEventListener('click', newRound);
bindAll(document.body, cfg);
cfg.subscribe(() => newRound());

el.shareBtn.addEventListener('click', () => {
  const row = [];
  for (let i = 1; i <= MAX_ROUND; i++) {
    row.push(state.over && i >= state.round ? '🟩' : '⬜');
  }
  const text = `看字形猜字 · 第 ${Math.min(state.round, MAX_ROUND)} 次${state.over ? '猜中' : '没中'}\n${row.join('')} 连击 ${state.stats.streak}\n${location.origin}${location.pathname.replace(/\/tools\/guess\.html$/, '/')}`;
  copyText(text, () => toast('成绩已复制'), () => toast('复制失败', true));
});

loadStats();
newRound();