/**
 * 数织（Nonogram / Picross）
 *
 * 题目怎么来：按难度密度随机生成一张 0/1 图案，再从每行 / 每列的连续 1 段推出数字提示。
 * 小棋盘会用求解器校验唯一解；超出可证明范围的大棋盘退回随机图案，过关判定以本局答案为准。
 *
 * 页面三个视图：难度菜单 / 历史记录 / 游戏页；成绩、金币按难度分档存在 localStorage。
 * 棋盘用一块 canvas 画：左侧行提示、顶部列提示、中间格子，100×100 也能渲染。
 */

import { $, escHtml, toastLazy } from '../../src/js/core/dom.js';
import { readJson, writeJson } from '../../src/js/core/storage.js';
import {
  generatePuzzle,
  cluesOf,
  patternFromSeed,
  rowSolved,
  colSolved,
  autoCrossSolved,
  isSolved,
  fmtTime
} from './nonogram-core.js';
import { solvePuzzle } from '../nonogram-scan/nonogram-scan-core.js';

/* ---------- 难度配置 ---------- */

const DIFFS = [
  { key: 'rumen',    label: '入门', n: 5,  density: 0.55, mistakes: 3 },
  { key: 'jian',     label: '简单', n: 8,  density: 0.50, mistakes: 3 },
  { key: 'zhong',    label: '中等', n: 10, density: 0.48, mistakes: 3 },
  { key: 'kun',      label: '困难', n: 15, density: 0.45, mistakes: 5 },
  { key: 'zhuanjia', label: '专家', n: 20, density: 0.42, mistakes: 5 },
  { key: 'dashi',    label: '大师', n: 30, density: 0.40, mistakes: 5 },
  { key: 'wangzhe',  label: '王者', n: 40, density: 0.38, mistakes: 5 }
];

const STORE_KEY = 'fontglyph-nonogram:v1';
const MAX_CUSTOM = 100;

let record = readJson(STORE_KEY, { coins: 0, boards: {} });

const el = {
  viewMenu: $('viewMenu'),
  viewHistory: $('viewHistory'),
  viewGame: $('viewGame'),
  ngTitle: $('ngTitle'),
  btnBack: $('btnBack'),
  btnHistory: $('btnHistory'),
  btnRestart: $('btnRestart'),
  btnHelpTop: $('btnHelpTop'),
  diffList: $('diffList'),
  historyList: $('historyList'),
  coins: $('coins'),
  timer: $('timer'),
  mistake: $('mistake'),
  stage: $('stage'),
  board: $('board'),
  toolbar: $('toolbar'),
  btnHint: $('btnHint'),
  btnHelp: $('btnHelp'),
  rowCustom: $('rowCustom'),
  custRows: $('custRows'),
  custCols: $('custCols'),
  custMistakes: $('custMistakes'),
  custDensity: $('custDensity'),
  custDensityLabel: $('custDensityLabel'),
  btnCustomStart: $('btnCustomStart'),
  resultTitle: $('resultTitle'),
  resultSub: $('resultSub'),
  resultTime: $('resultTime'),
  resultMistake: $('resultMistake'),
  resultCoin: $('resultCoin'),
  btnResultMenu: $('btnResultMenu'),
  btnResultNext: $('btnResultNext')
};

const ctx = el.board.getContext('2d');
const dpr = Math.min(2, window.devicePixelRatio || 1);

/* 格尺寸约束：fitCell 是棋盘刚好放进剩余可视区域时的格宽；
   zoom=1 即满视口，放大不超过它（maxZoom=1），缩小不低于 MIN_CELL。 */
const MIN_CELL = 5;
const MAX_CELL = 120;

/* 唯一解证明：格数超过上限的棋盘求解代价过高，不再跑求解器，退回随机出题。
   探针实测 ≤12×12 出题平均个位数毫秒、最坏十几毫秒；15×15 重试最坏可达秒级，故排除。 */
const PROVE_MAX_CELLS = 144;
const SOLVER_DEADLINE_MS = 400;
const GEN_ATTEMPTS = 24;

function makeSolver(rows, cols) {
  if (rows * cols > PROVE_MAX_CELLS) return null;
  return (rowClues, colClues) =>
    solvePuzzle(rowClues, colClues, { maxSolutions: 2, deadlineMs: SOLVER_DEADLINE_MS });
}

/* 内置关卡库：20~100 正方形各 100 关，单文件 fetch 一次缓存；只存种子，运行时还原。
   非正方形或库内没有的边长，回退随机出题。 */
const BANK_URL = './puzzles/banks.json';
let bankCache = undefined;

async function ensureBank() {
  if (bankCache !== undefined) return bankCache;
  try {
    const res = await fetch(BANK_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    bankCache = await res.json();
  } catch (err) {
    bankCache = null;
  }
  return bankCache;
}

/** 按棋盘尺寸取内置题；命中返回答案 Uint8Array，否则返回 null */
function pickBankSolution(bank, rows, cols, level) {
  if (!bank || !bank.sizes || rows !== cols) return null;
  const entry = bank.sizes[String(rows)];
  if (!entry || !Array.isArray(entry.seeds) || !entry.seeds.length) return null;
  const idx = (((level - 1) % entry.seeds.length) + entry.seeds.length) % entry.seeds.length;
  return patternFromSeed(rows, cols, entry.density, entry.seeds[idx]);
}

/* ---------- 本局状态 ---------- */

let G = null;
let tool = 'fill';
let painting = false;
let lastPaintKey = '';
let zoom = 1;

const layout = {
  bandL: 40, bandT: 30, cell: 20, w: 0, h: 0,
  fitCell: 20, minZoom: 1, maxZoom: 1
};

/* ---------- 存储 ---------- */

function saveRecord() {
  writeJson(STORE_KEY, record);
}

function boardRec(key) {
  return record.boards[key];
}

/* ---------- 出题 ---------- */

function diffConfig(d) {
  const rec = boardRec(d.key);
  return {
    diffKey: d.key,
    label: d.label,
    level: ((rec && rec.done) || 0) + 1,
    rows: d.n,
    cols: d.n,
    density: d.density,
    maxMistakes: d.mistakes
  };
}

async function startGame(cfg) {
  stopTimer();
  const bank = await ensureBank();
  let solution = pickBankSolution(bank, cfg.rows, cfg.cols, cfg.level);
  if (!solution) {
    solution = generatePuzzle(cfg.rows, cfg.cols, cfg.density, {
      solver: makeSolver(cfg.rows, cfg.cols),
      maxAttempts: GEN_ATTEMPTS
    });
  }
  const { rowClues, colClues } = cluesOf(solution, cfg.rows, cfg.cols);
  G = {
    cfg,
    solution,
    player: new Uint8Array(cfg.rows * cfg.cols),
    rowClues,
    colClues,
    mistakes: 0,
    seconds: 0,
    started: false,
    over: false,
    won: false,
    timer: null,
    flash: null,
    hover: null
  };

  el.timer.textContent = '00:00';
  el.coins.textContent = String(record.coins);
  updateMistakeLabel();
  zoom = 1;
  openView('game');
  fitCanvas();
  draw();
  // 视图刚切换，等布局 settled 后再按真实尺寸重算一次，避免首帧读到 0 宽高
  requestAnimationFrame(relayout);
}

/* ---------- 计时 ---------- */

function startTimer() {
  G.timer = setInterval(() => {
    if (!G || G.over) return;
    G.seconds++;
    el.timer.textContent = fmtTime(G.seconds);
  }, 1000);
}

function stopTimer() {
  if (G && G.timer) {
    clearInterval(G.timer);
    G.timer = null;
  }
}

/* ---------- 画布布局 ---------- */

function clueFontSize(cell) {
  if (cell >= 40) return 18;
  if (cell >= 24) return 15;
  if (cell >= 14) return 13;
  if (cell >= 10) return 11;
  return 9;
}

function fitCanvas() {
  const stagePad = 16;
  const availW = Math.max(120, (el.stage.clientWidth || 320) - stagePad * 2);
  const availH = Math.max(120, (el.stage.clientHeight || 280) - stagePad * 2);
  // 先用估算格宽选定提示字号，再按该字号量提示区宽度，避免大格时数字被压
  const estCell = Math.min(availW / G.cfg.cols, availH / G.cfg.rows);
  const fs = clueFontSize(estCell);
  ctx.font = `${fs}px ui-monospace, SFMono-Regular, Consolas, monospace`;
  // 行提示区按最长一行提示的实际文字宽度留，避免数字压进棋盘
  let bandL = 34;
  for (const runs of G.rowClues) {
    bandL = Math.max(bandL, ctx.measureText(runs.join(' ')).width + 14);
  }
  layout.bandL = bandL;
  const maxCol = Math.max(...G.colClues.map((c) => c.length));
  layout.bandT = Math.max(26, maxCol * (fs * 1.5) + 10);

  // 棋盘刚好放进剩余可视区域时的格宽（小棋盘不再被固定上限压小）
  let fitCell = Math.min(
    (availW - layout.bandL) / G.cfg.cols,
    (availH - layout.bandT) / G.cfg.rows,
    MAX_CELL
  );
  fitCell = Math.max(3, fitCell);
  layout.fitCell = fitCell;

  // 缩放区间：放大不超过满视口，缩小格宽不低于 MIN_CELL
  layout.maxZoom = 1;
  layout.minZoom = Math.min(1, MIN_CELL / fitCell);
  zoom = Math.min(layout.maxZoom, Math.max(layout.minZoom, zoom));
  layout.cell = fitCell * zoom;

  layout.w = layout.bandL + layout.cell * G.cfg.cols;
  layout.h = layout.bandT + layout.cell * G.cfg.rows;
  el.board.width = Math.round(layout.w * dpr);
  el.board.height = Math.round(layout.h * dpr);
  el.board.style.width = `${Math.round(layout.w)}px`;
  el.board.style.height = `${Math.round(layout.h)}px`;
}

/* ---------- 绘制 ---------- */

function drawCross(ctx, px, py) {
  const c = layout.cell;
  const pad = c * 0.28;
  ctx.strokeStyle = '#98a1b0';
  ctx.lineWidth = Math.max(1.2, c * 0.09);
  ctx.beginPath();
  ctx.moveTo(px + pad, py + pad);
  ctx.lineTo(px + c - pad, py + c - pad);
  ctx.moveTo(px + c - pad, py + pad);
  ctx.lineTo(px + pad, py + c - pad);
  ctx.stroke();
}

function drawQuestion(ctx, px, py) {
  ctx.fillStyle = '#b6bdc9';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${Math.max(9, layout.cell * 0.55)}px ui-monospace, SFMono-Regular, Consolas, monospace`;
  ctx.fillText('?', px + layout.cell / 2, py + layout.cell / 2 + 1);
}

function drawGrid(ctx) {
  const { bandL, bandT, cell } = layout;
  ctx.lineWidth = 1;
  for (let i = 0; i <= G.cfg.cols; i++) {
    const x = bandL + i * cell;
    ctx.strokeStyle = i % 5 === 0 ? '#b9c0cc' : '#e4e7ee';
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, bandT);
    ctx.lineTo(Math.round(x) + 0.5, bandT + cell * G.cfg.rows);
    ctx.stroke();
  }
  for (let j = 0; j <= G.cfg.rows; j++) {
    const y = bandT + j * cell;
    ctx.strokeStyle = j % 5 === 0 ? '#b9c0cc' : '#e4e7ee';
    ctx.beginPath();
    ctx.moveTo(bandL, Math.round(y) + 0.5);
    ctx.lineTo(bandL + cell * G.cfg.cols, Math.round(y) + 0.5);
    ctx.stroke();
  }
}

function drawClues(ctx) {
  const fs = clueFontSize(layout.cell);
  ctx.font = `${fs}px ui-monospace, SFMono-Regular, Consolas, monospace`;

  for (let y = 0; y < G.cfg.rows; y++) {
    const solved = rowSolved(G.solution, G.player, G.cfg.cols, y);
    ctx.fillStyle = solved ? '#98a1b0' : '#1b1f27';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const cy = layout.bandT + y * layout.cell + layout.cell / 2;
    ctx.fillText(G.rowClues[y].join(' '), layout.bandL - 10, cy);
  }

  const lineH = fs * 1.5;
  for (let x = 0; x < G.cfg.cols; x++) {
    const solved = colSolved(G.solution, G.player, G.cfg.cols, G.cfg.rows, x);
    ctx.fillStyle = solved ? '#98a1b0' : '#1b1f27';
    ctx.textAlign = 'center';
    const runs = G.colClues[x];
    const cx = layout.bandL + x * layout.cell + layout.cell / 2;
    runs.forEach((r, i) => {
      const y = layout.bandT - 6 - (runs.length - 1 - i) * lineH;
      ctx.textBaseline = 'middle';
      ctx.fillText(String(r), cx, y);
    });
  }
}

function draw() {
  if (!G) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, layout.w, layout.h);
  ctx.fillStyle = '#f7f8fb';
  ctx.fillRect(0, 0, layout.w, layout.h);

  // 悬停行列高亮
  if (G.hover && !G.over) {
    const { x, y } = G.hover;
    ctx.fillStyle = 'rgba(76, 92, 245, 0.07)';
    ctx.fillRect(layout.bandL, layout.bandT + y * layout.cell, layout.cell * G.cfg.cols, layout.cell);
    ctx.fillRect(layout.bandL + x * layout.cell, layout.bandT, layout.cell, layout.cell * G.cfg.rows);
  }

  for (let y = 0; y < G.cfg.rows; y++) {
    for (let x = 0; x < G.cfg.cols; x++) {
      const i = y * G.cfg.cols + x;
      const st = G.player[i];
      const px = layout.bandL + x * layout.cell;
      const py = layout.bandT + y * layout.cell;
      if (st === 1) {
        ctx.fillStyle = '#22304a';
        ctx.fillRect(px + 0.5, py + 0.5, layout.cell - 1, layout.cell - 1);
      } else if (st === 2) {
        drawCross(ctx, px, py);
      } else if (st === 3) {
        drawQuestion(ctx, px, py);
      }
    }
  }

  // 错误格红闪
  if (G.flash) {
    ctx.fillStyle = 'rgba(220, 38, 38, 0.22)';
    ctx.fillRect(
      layout.bandL + G.flash.x * layout.cell,
      layout.bandT + G.flash.y * layout.cell,
      layout.cell,
      layout.cell
    );
  }

  drawGrid(ctx);
  drawClues(ctx);
}

/* ---------- 交互 ---------- */

function cellFromEvent(e) {
  const r = el.board.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left - layout.bandL) / layout.cell);
  const y = Math.floor((e.clientY - r.top - layout.bandT) / layout.cell);
  if (x < 0 || y < 0 || x >= G.cfg.cols || y >= G.cfg.rows) return null;
  return { x, y };
}

function updateMistakeLabel() {
  el.mistake.textContent = `${G.mistakes}/${G.cfg.maxMistakes}`;
}

function commitChange() {
  // 已完成的行 / 列自动把剩余空格打成叉号，再重绘并判定过关
  autoCrossSolved(G.solution, G.player, G.cfg.cols, G.cfg.rows);
  draw();
  checkWin();
}

/* 提示：自动补对一格，不扣金币、不限次数（先免费开放；后续要收费再加金币校验）。 */
function hint() {
  if (!G || G.over) return;
  if (!G.started) {
    G.started = true;
    startTimer();
  }
  let target = -1;
  for (let i = 0; i < G.solution.length; i++) {
    const want = G.solution[i];
    const correct = want === 1 ? G.player[i] === 1 : G.player[i] === 2;
    if (!correct) { target = i; break; }
  }
  if (target < 0) {
    toastLazy('本局已全部填对');
    return;
  }
  G.player[target] = G.solution[target] === 1 ? 1 : 2;
  commitChange();
}

function applyCell(x, y, button, allowToggle = true) {
  if (!G || G.over) return;
  if (!G.started) {
    G.started = true;
    startTimer();
  }
  const i = y * G.cfg.cols + x;
  const activeTool = button === 2 ? 'cross' : tool;
  const cur = G.player[i];

  if (activeTool === 'eraser') {
    if (cur !== 0) {
      G.player[i] = 0;
      commitChange();
    }
    return;
  }

  const next = { fill: 1, cross: 2, question: 3 }[activeTool];
  // 拖动连续落子时不做“再点一次取消”，避免抖动把刚落下的标记清掉
  if (cur === next) {
    if (!allowToggle) return;
    G.player[i] = 0;
    commitChange();
    return;
  }

  if (activeTool === 'fill') {
    if (G.solution[i] === 1) {
      G.player[i] = 1;
    } else {
      G.mistakes++;
      G.flash = { x, y };
      setTimeout(() => {
        if (G) {
          G.flash = null;
          draw();
        }
      }, 600);
      updateMistakeLabel();
      draw();
      if (G.mistakes >= G.cfg.maxMistakes) {
        fail();
        return;
      }
      return;
    }
  } else {
    G.player[i] = next;
  }
  commitChange();
}

function checkWin() {
  if (isSolved(G.solution, G.player)) win();
}

function win() {
  G.over = true;
  G.won = true;
  stopTimer();
  const b = record.boards[G.cfg.diffKey] ||
    (record.boards[G.cfg.diffKey] = { done: 0, best: null, total: 0 });
  b.done++;
  b.total += G.seconds;
  if (b.best == null || G.seconds < b.best) b.best = G.seconds;
  record.coins += 1;
  saveRecord();
  el.coins.textContent = String(record.coins);

  el.resultTitle.textContent = '过关';
  el.resultSub.textContent = `${G.cfg.label} 第 ${G.cfg.level} 关`;
  el.resultTime.textContent = fmtTime(G.seconds);
  el.resultMistake.textContent = String(G.mistakes);
  el.resultCoin.textContent = '+1';
  el.btnResultNext.textContent = '下一关';
  openModal('modalResult');
}

function fail() {
  G.over = true;
  G.won = false;
  stopTimer();
  el.resultTitle.textContent = '挑战失败';
  el.resultSub.textContent = '错误次数已用完，再试一次';
  el.resultTime.textContent = fmtTime(G.seconds);
  el.resultMistake.textContent = `${G.mistakes}/${G.cfg.maxMistakes}`;
  el.resultCoin.textContent = '0';
  el.btnResultNext.textContent = '再来一局';
  openModal('modalResult');
}

el.board.addEventListener('pointerdown', (e) => {
  if (!G || G.over) return;
  e.preventDefault();
  try { el.board.setPointerCapture(e.pointerId); } catch (_) {}
  painting = true;
  lastPaintKey = '';
  const cell = cellFromEvent(e);
  if (cell) {
    lastPaintKey = `${cell.x},${cell.y}`;
    applyCell(cell.x, cell.y, e.button, true);
  }
});

el.board.addEventListener('pointermove', (e) => {
  if (!G) return;
  const cell = cellFromEvent(e);
  G.hover = cell;
  if (painting && cell) {
    const key = `${cell.x},${cell.y}`;
    if (key !== lastPaintKey) {
      lastPaintKey = key;
      applyCell(cell.x, cell.y, e.button, false);
    }
  } else {
    draw();
  }
});

const endPaint = () => { painting = false; lastPaintKey = ''; };
el.board.addEventListener('pointerup', endPaint);
el.board.addEventListener('pointercancel', endPaint);
el.board.addEventListener('contextmenu', (e) => e.preventDefault());

/* 滚轮缩放：向上滚放大、向下滚缩小；上限满视口，下限格宽 MIN_CELL */
el.stage.addEventListener('wheel', (e) => {
  if (!G) return;
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.09 : 1 / 1.09;
  zoom = Math.min(layout.maxZoom, Math.max(layout.minZoom, zoom * factor));
  const cx = el.stage.scrollLeft + el.stage.clientWidth / 2;
  const cy = el.stage.scrollTop + el.stage.clientHeight / 2;
  fitCanvas();
  draw();
  el.stage.scrollLeft = cx - el.stage.clientWidth / 2;
  el.stage.scrollTop = cy - el.stage.clientHeight / 2;
}, { passive: false });

/* ---------- 视图导航 ---------- */

function openView(name) {
  el.viewMenu.hidden = name !== 'menu';
  el.viewHistory.hidden = name !== 'history';
  el.viewGame.hidden = name !== 'game';
  el.btnBack.hidden = name === 'menu';
  el.btnRestart.hidden = name !== 'game';
  el.btnHelpTop.hidden = name !== 'game';
  el.btnHistory.hidden = name === 'history';
  el.ngTitle.textContent = name === 'history' ? '记录' : '数织';
  document.body.classList.toggle('ng-game-on', name === 'game');
}

function renderMenu() {
  el.diffList.innerHTML = DIFFS.map((d) => {
    const rec = boardRec(d.key);
    const level = (rec && rec.done) || 0;
    return `<div class="ng-row" data-key="${d.key}" role="button" tabindex="0">
      <span class="ng-row-name">${escHtml(d.label)}</span>
      <span class="ng-row-meta">第 ${level + 1} 关</span>
      <svg class="ng-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
    </div>`;
  }).join('');
}

function renderHistory() {
  const items = DIFFS.map((d) => ({ key: d.key, label: d.label, rec: boardRec(d.key) }))
    .concat([{ key: 'custom', label: '自定义', rec: boardRec('custom') }]);
  el.historyList.innerHTML = items.map((it) => {
    const done = (it.rec && it.rec.done) || 0;
    const best = it.rec && it.rec.best != null ? fmtTime(it.rec.best) : '—';
    const avg = done ? fmtTime(Math.round(it.rec.total / done)) : '—';
    return `<div class="ng-history-group">
      <h2>${escHtml(it.label)}</h2>
      <div class="ng-history-card">
        <div class="ng-history-row"><span>完成局数</span><b>${done}</b></div>
        <div class="ng-history-row"><span>最好成绩</span><b>${best}</b></div>
        <div class="ng-history-row"><span>平均时间</span><b>${avg}</b></div>
      </div>
    </div>`;
  }).join('');
}

el.diffList.addEventListener('click', (e) => {
  const row = e.target.closest('.ng-row');
  if (!row) return;
  const d = DIFFS.find((x) => x.key === row.dataset.key);
  if (!d) return;
  startGame(diffConfig(d));
});

el.diffList.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const row = e.target.closest('.ng-row');
  if (!row) return;
  const d = DIFFS.find((x) => x.key === row.dataset.key);
  if (d) startGame(diffConfig(d));
});

el.btnBack.addEventListener('click', () => {
  stopTimer();
  renderMenu();
  openView('menu');
});

el.btnHistory.addEventListener('click', () => {
  stopTimer();
  renderHistory();
  openView('history');
});

el.btnRestart.addEventListener('click', () => {
  if (G) startGame({ ...G.cfg });
});

el.btnResultMenu.addEventListener('click', () => {
  closeModal('modalResult');
  renderMenu();
  openView('menu');
});

el.btnResultNext.addEventListener('click', () => {
  closeModal('modalResult');
  const cfg = { ...G.cfg };
  if (G.won) cfg.level += 1;
  startGame(cfg);
});

/* ---------- 工具栏 ---------- */

el.toolbar.addEventListener('click', (e) => {
  const btn = e.target.closest('.ng-tool[data-tool]');
  if (!btn) return;
  tool = btn.dataset.tool;
  document.querySelectorAll('.ng-tool[data-tool]')
    .forEach((b) => b.classList.toggle('is-active', b === btn));
});

/* ---------- 弹窗 ---------- */

function openModal(id) {
  $(id).hidden = false;
  document.body.classList.add('modal-open');
}

function closeModal(id) {
  $(id).hidden = true;
  document.body.classList.remove('modal-open');
}

document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.close));
});

el.btnHint.addEventListener('click', hint);
el.btnHelp.addEventListener('click', () => openModal('modalHelp'));
el.btnHelpTop.addEventListener('click', () => openModal('modalHelp'));

/* ---------- 自定义布局 ---------- */

el.rowCustom.addEventListener('click', () => openModal('modalCustom'));
el.rowCustom.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') openModal('modalCustom');
});

el.custDensity.addEventListener('input', () => {
  el.custDensityLabel.textContent = `${el.custDensity.value}%`;
});

el.btnCustomStart.addEventListener('click', () => {
  const rows = parseInt(el.custRows.value, 10);
  const cols = parseInt(el.custCols.value, 10);
  const density = parseInt(el.custDensity.value, 10) / 100;
  const maxMistakes = parseInt(el.custMistakes.value, 10);

  if (!Number.isFinite(rows) || !Number.isFinite(cols) ||
      rows < 1 || cols < 1 || rows > MAX_CUSTOM || cols > MAX_CUSTOM) {
    toastLazy(`行列需在 1 ~ ${MAX_CUSTOM} 之间`, true);
    return;
  }

  const rec = boardRec('custom');
  closeModal('modalCustom');
  startGame({
    diffKey: 'custom',
    label: '自定义',
    level: ((rec && rec.done) || 0) + 1,
    rows,
    cols,
    density,
    maxMistakes
  });
});

/* ---------- 初始化 ---------- */

function relayout() {
  if (!G) return;
  fitCanvas();
  draw();
}

/* 舞台尺寸变化（地址 Bar 收起、横竖屏、窗口拖拽）都重算；ResizeObserver 覆盖面板自身尺寸，window resize 作兜底。 */
window.addEventListener('resize', relayout);
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(relayout).observe(el.stage);
}

renderMenu();
renderHistory();
openView('menu');
