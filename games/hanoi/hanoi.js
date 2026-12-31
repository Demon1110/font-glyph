/**
 * 汉诺塔（Tower of Hanoi）
 *
 * 关卡固定 8 关，盘数 3~10，逐关解锁；成绩按「最少步数 2^n - 1」评星，金币用来买提示。
 *
 * 局面只有一件事：每个盘在哪根柱子上（pos[盘号] = 柱下标）。渲染层把每个盘做成一块
 * 绝对定位的元素，只在局面变化后重算 transform，位移过渡交给 CSS——所以大关小关
 * 共用一套动画，不需要给每根柱子单独维护 DOM 堆栈。
 */

import { $, toastLazy } from '../../src/js/core/dom.js';
import { readJson, writeJson } from '../../src/js/core/storage.js';
import {
  GOAL,
  PEG_NAMES,
  newState,
  topDisk,
  stackOf,
  canMove,
  applyMove,
  isSolved,
  solve,
  scramble,
  nextMove,
  starsFor,
  coinReward,
  fmtTime
} from './hanoi-core.js';

/* ---------- 关卡与存档 ---------- */

/* 前 8 关经典递进：整摞盘在起点，从零搬，最少步数 2^n − 1。
   第 9 关起换成「残局还原」：开局是一副打散过的盘（steps 就是它离还原的
   最少步数，同一关每次都一样），盘数照样往上走，但步数停在几十步，玩得动。 */
const LEVELS = [
  { disks: 3 },
  { disks: 4 },
  { disks: 5 },
  { disks: 6 },
  { disks: 7 },
  { disks: 8 },
  { disks: 9 },
  { disks: 10 },
  { disks: 6, steps: 12 },
  { disks: 7, steps: 16 },
  { disks: 7, steps: 22 },
  { disks: 8, steps: 28 },
  { disks: 8, steps: 36 },
  { disks: 9, steps: 44 },
  { disks: 9, steps: 54 },
  { disks: 10, steps: 64 },
  { disks: 10, steps: 76 },
  { disks: 11, steps: 88 },
  { disks: 11, steps: 100 },
  { disks: 12, steps: 118 }
];

/* 每关的开局局面与最少步数只算一次：残局最少步数就是 steps，
   经典关是 2^n − 1（照样走一遍 solve()，两套算法互为校验）。 */
const PLANS = LEVELS.map((cfg, i) => {
  const level = i + 1;
  const start = cfg.steps
    ? scramble(cfg.disks, level * 7919 + 13, cfg.steps)
    : newState(cfg.disks);
  return {
    level,
    disks: cfg.disks,
    mixed: !!cfg.steps,
    start,
    optimal: solve(start).length
  };
});

const HINT_COST = 6;
/* 提示先免费：自己玩的时候不想被金币卡住。扣币那条路留着，把这里改回 false 就恢复收费，
   顶栏价签、说明文案、金币判定都跟着 HINT_FREE 走。 */
const HINT_FREE = true;
const AUTO_DELAY = 300;
const STORE_KEY = 'fontglyph-hanoi:v1';
const TIP_DEFAULT = '点一根柱子拿起最上面的盘，再点另一根放下；大盘不能压小盘。';

let record = readJson(STORE_KEY, { coins: 0, levels: {} });
if (!record.levels) record.levels = {};

/** 本局状态 */
let G = null;
let tick = null;
let autoTimer = null;

const el = {
  viewMenu: $('viewMenu'),
  viewGame: $('viewGame'),
  hnTitle: $('hnTitle'),
  btnBack: $('btnBack'),
  btnHelpTop: $('btnHelpTop'),
  coins: $('coins'),
  sumCleared: $('sumCleared'),
  sumStars: $('sumStars'),
  sumCoins: $('sumCoins'),
  progressBar: $('progressBar'),
  levelGrid: $('levelGrid'),
  levelNo: $('levelNo'),
  diskNo: $('diskNo'),
  levelMode: $('levelMode'),
  timer: $('timer'),
  steps: $('steps'),
  optimal: $('optimal'),
  stage: $('stage'),
  disks: $('disks'),
  pegs: document.querySelectorAll('.hn-peg'),
  btnUndo: $('btnUndo'),
  btnRestart: $('btnRestart'),
  btnHint: $('btnHint'),
  btnAuto: $('btnAuto'),
  autoLabel: $('autoLabel'),
  btnHelp: $('btnHelp'),
  tipLine: $('tipLine'),
  resultTitle: $('resultTitle'),
  resultStars: $('resultStars'),
  resultSub: $('resultSub'),
  resultSteps: $('resultSteps'),
  resultOptimal: $('resultOptimal'),
  resultTime: $('resultTime'),
  resultCoin: $('resultCoin'),
  btnResultMenu: $('btnResultMenu'),
  btnResultRetry: $('btnResultRetry'),
  btnResultNext: $('btnResultNext')
};

/* ---------- 存档 ---------- */

function saveRecord() {
  writeJson(STORE_KEY, record);
}

function levelRec(level) {
  return record.levels[level];
}

function isCleared(level) {
  const rec = levelRec(level);
  return !!(rec && rec.cleared);
}

function isUnlocked(level) {
  return level === 1 || isCleared(level - 1);
}

function clearedCount() {
  return LEVELS.filter((_, i) => isCleared(i + 1)).length;
}

function starCount() {
  return LEVELS.reduce((sum, _, i) => {
    const rec = levelRec(i + 1);
    return sum + ((rec && rec.stars) || 0);
  }, 0);
}

function updateCoins() {
  el.coins.textContent = String(record.coins);
  el.sumCoins.textContent = String(record.coins);
}

/* ---------- 关卡列表 ---------- */

function starItems(stars) {
  let out = '';
  for (let k = 1; k <= 3; k++) out += `<i class="hn-star${k <= stars ? ' is-on' : ''}">★</i>`;
  return out;
}

function starsHtml(stars) {
  return `<span class="hn-stars">${starItems(stars)}</span>`;
}

const LOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2.2"/><path d="M8.6 10.5V8a3.4 3.4 0 0 1 6.8 0v2.5"/></svg>';

function renderMenu() {
  const total = LEVELS.length;
  const done = clearedCount();
  el.sumCleared.textContent = `${done} / ${total}`;
  el.sumStars.textContent = `${starCount()} / ${total * 3}`;
  el.progressBar.style.width = `${(done / total) * 100}%`;

  el.levelGrid.innerHTML = PLANS.map((plan) => {
    const level = plan.level;
    if (!isUnlocked(level)) {
      return `<button class="hn-level is-lock" type="button" disabled>
        <span class="hn-level-no">第 ${level} 关</span>
        <span class="hn-lock">${LOCK_SVG}</span>
        <span class="hn-level-note">通关上一关解锁</span>
      </button>`;
    }
    const rec = levelRec(level);
    const stars = (rec && rec.stars) || 0;
    const best = rec && rec.best != null ? `最佳 ${rec.best} 步` : '未通关';
    return `<button class="hn-level${rec && rec.cleared ? ' is-done' : ''}" type="button" data-level="${level}">
      <span class="hn-level-no">第 ${level} 关</span>
      ${starsHtml(stars)}
      <span class="hn-level-meta">${plan.disks} ${plan.mixed ? '盘残局' : '个盘'} · 最少 ${plan.optimal} 步</span>
      <span class="hn-level-best">${best}</span>
    </button>`;
  }).join('');
}

/* ---------- 舞台排版 ---------- */

function stageMetrics() {
  const w = el.stage.clientWidth;
  const h = el.stage.clientHeight;
  const colW = w / 3;
  const floorH = 26;
  const n = G ? G.n : 3;
  const diskH = Math.max(12, Math.min(34, Math.floor((h - floorH - 30) / n)));
  return {
    h,
    floorH,
    diskH,
    maxW: colW * 0.84,
    minW: colW * 0.34,
    centers: [colW * 0.5, colW * 1.5, colW * 2.5]
  };
}

function diskWidth(s, L) {
  const n = G.n;
  if (n === 1) return L.maxW;
  return L.minW + ((L.maxW - L.minW) * (s - 1)) / (n - 1);
}

function paint() {
  if (!G) return;
  const L = stageMetrics();

  // stackOf 给的是「从底到顶：大 → 小」，i = 0 落在最下面，正好是大盘压底
  for (let peg = 0; peg < 3; peg++) {
    const stack = stackOf(G.pos, peg);
    for (let i = 0; i < stack.length; i++) {
      const s = stack[i];
      const disk = G.diskEls[s];
      if (!disk) continue;
      const w = diskWidth(s, L);
      const x = L.centers[peg] - w / 2;
      let y = L.h - L.floorH - (i + 1) * L.diskH;
      if (G.picked === s) y -= Math.max(14, Math.round(L.diskH * 0.75));

      disk.style.width = `${w.toFixed(1)}px`;
      disk.style.height = `${Math.max(10, L.diskH - 2)}px`;
      disk.style.fontSize = `${Math.max(9, Math.min(13, L.diskH * 0.52)).toFixed(1)}px`;
      disk.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      disk.classList.toggle('is-picked', G.picked === s);
    }
  }
}

function buildDisks() {
  el.disks.innerHTML = '';
  G.diskEls = [];
  for (let s = 1; s <= G.n; s++) {
    const disk = document.createElement('div');
    disk.className = 'hn-disk';
    disk.dataset.size = String(s);
    disk.textContent = String(s);
    disk.style.setProperty('--hn-tone', `var(--hn-c${((s - 1) % 12) + 1})`);
    el.disks.appendChild(disk);
    G.diskEls[s] = disk;
  }
}

/* ---------- 计时 ---------- */

function startTimer() {
  stopTimer();
  tick = setInterval(() => {
    if (!G || G.over) return stopTimer();
    G.seconds++;
    el.timer.textContent = fmtTime(G.seconds);
  }, 1000);
}

function stopTimer() {
  if (tick) clearInterval(tick);
  tick = null;
}

/* ---------- 开局 ---------- */

function startLevel(level) {
  stopTimer();
  stopAuto();
  const plan = PLANS[level - 1];
  const n = plan.disks;
  G = {
    level,
    n,
    mixed: plan.mixed,
    optimal: plan.optimal,
    pos: plan.start.slice(),
    steps: 0,
    seconds: 0,
    started: false,
    over: false,
    picked: 0,
    history: [],
    diskEls: []
  };

  el.levelNo.textContent = String(level);
  el.diskNo.textContent = String(n);
  el.levelMode.textContent = plan.mixed ? '（残局）' : '';
  el.optimal.textContent = String(plan.optimal);
  el.steps.textContent = '0';
  el.timer.textContent = '00:00';
  el.tipLine.textContent = TIP_DEFAULT;

  // 舞台高度交给 CSS：只把盘数写进 --hn-disks，桌面 / 手机各有一套取值
  el.stage.style.setProperty('--hn-disks', String(n));

  buildDisks();
  openView('game');
  paint();
  renderMenu();
  updateCoins();
}

/* ---------- 交互 ---------- */

function shake(disk) {
  if (!disk) return;
  disk.classList.remove('is-shake');
  void disk.offsetWidth;
  disk.classList.add('is-shake');
  setTimeout(() => disk && disk.classList.remove('is-shake'), 420);
}

function flashPeg(peg) {
  const nodes = el.pegs[peg];
  if (!nodes) return;
  nodes.classList.remove('is-flash');
  void nodes.offsetWidth;
  nodes.classList.add('is-flash');
  setTimeout(() => nodes.classList.remove('is-flash'), 1600);
}

/** 走一步合法搬运：点柱子与自动玩共用一条路——记历史、计步、开表、判胜负 */
function moveDisk(from, to) {
  const disk = applyMove(G.pos, from, to);
  G.history.push([from, to, disk]);
  G.steps++;
  if (!G.started) {
    G.started = true;
    startTimer();
  }
  el.steps.textContent = String(G.steps);
  paint();
  if (isSolved(G.pos, GOAL)) win();
}

function tapPeg(peg) {
  if (!G || G.over) return;
  stopAuto();

  if (!G.picked) {
    const top = topDisk(G.pos, peg);
    if (!top) {
      toastLazy('这根柱子上没有盘');
      return;
    }
    G.picked = top;
    el.tipLine.textContent = `拿起 ${top} 号盘，再点一根柱子放下`;
    paint();
    return;
  }

  const s = G.picked;
  const from = G.pos[s];
  if (from === peg) {
    G.picked = 0;
    el.tipLine.textContent = TIP_DEFAULT;
    paint();
    return;
  }
  if (!canMove(G.pos, from, peg)) {
    shake(G.diskEls[s]);
    toastLazy(`${s} 号盘压不住${PEG_NAMES[peg]}柱上的大盘`, true);
    return;
  }

  G.picked = 0;
  el.tipLine.textContent = TIP_DEFAULT;
  moveDisk(from, peg);
}

function undo() {
  if (!G || G.over) return;
  stopAuto();
  const last = G.history.pop();
  if (!last) {
    toastLazy('还没有可以撤销的步');
    return;
  }
  const [from, to, disk] = last;
  G.pos[disk] = from;
  G.steps = Math.max(0, G.steps - 1);
  G.picked = 0;
  el.steps.textContent = String(G.steps);
  el.tipLine.textContent = TIP_DEFAULT;
  paint();
}

function hint() {
  if (!G || G.over) return;
  stopAuto();
  if (!HINT_FREE && record.coins < HINT_COST) {
    toastLazy(`金币不够，提示要 ${HINT_COST} 枚`, true);
    return;
  }
  const mv = nextMove(G.pos, GOAL);
  if (!mv) {
    toastLazy('已经全部归位了');
    return;
  }
  if (!HINT_FREE) {
    record.coins -= HINT_COST;
    saveRecord();
    updateCoins();
  }

  const [from, to, disk] = mv;
  G.picked = 0;
  paint();
  flashPeg(from);
  flashPeg(to);
  el.tipLine.textContent = `提示：把 ${disk} 号盘从${PEG_NAMES[from]}柱搬到${PEG_NAMES[to]}柱`;
}

/* ---------- 自动玩 ---------- */

/* 从当前局面按最优路线一路搬到底，每 AUTO_DELAY 毫秒一步，肉眼能看清怎么走。
   任何手动动作（点柱子、撤销、提示、重开、返回）都会先把它停掉。 */
function autoTick() {
  if (!G || G.over) return stopAuto();
  const mv = nextMove(G.pos, GOAL);
  if (!mv) return stopAuto();
  G.picked = 0;
  moveDisk(mv[0], mv[1]);
  if (G.over) stopAuto();
}

function stopAuto() {
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = null;
  el.btnAuto.classList.remove('is-on');
  el.btnAuto.setAttribute('aria-pressed', 'false');
  el.autoLabel.textContent = '自动玩';
}

function startAuto() {
  if (!G || G.over) return;
  G.picked = 0;
  el.tipLine.textContent = '自动玩中：按最优路线一步一步搬，想接手就点「暂停」';
  paint();
  el.btnAuto.classList.add('is-on');
  el.btnAuto.setAttribute('aria-pressed', 'true');
  el.autoLabel.textContent = '暂停';
  autoTimer = setInterval(autoTick, AUTO_DELAY);
  autoTick();
}

function toggleAuto() {
  if (autoTimer) {
    stopAuto();
    if (G && !G.over) el.tipLine.textContent = '已暂停，接着自己搬';
    return;
  }
  startAuto();
}

/* ---------- 过关 ---------- */

function win() {
  if (!G || G.over) return;
  G.over = true;
  stopTimer();
  stopAuto();
  G.picked = 0;
  paint();

  const opt = G.optimal;
  const stars = starsFor(G.steps, opt);
  const rec = record.levels[G.level] ||
    (record.levels[G.level] = { cleared: false, stars: 0, best: null, time: null });
  const first = !rec.cleared;

  rec.cleared = true;
  rec.stars = Math.max(rec.stars || 0, stars);
  rec.best = rec.best == null ? G.steps : Math.min(rec.best, G.steps);
  rec.time = rec.time == null ? G.seconds : Math.min(rec.time, G.seconds);

  const gain = coinReward(stars) + (first ? 3 : 0);
  record.coins += gain;
  saveRecord();
  updateCoins();
  renderMenu();

  el.resultTitle.textContent = first ? '过关' : '又通关一次';
  el.resultStars.innerHTML = starItems(stars);
  el.resultSub.textContent = stars < 3
    ? `第 ${G.level} 关 · 再省 ${G.steps - opt} 步就是三星`
    : `第 ${G.level} 关 · ${G.n} 个盘${G.mixed ? '残局' : ''}，踩着最少步数`;
  el.resultSteps.textContent = G.steps === opt ? `${G.steps}（最优）` : String(G.steps);
  el.resultOptimal.textContent = String(opt);
  el.resultTime.textContent = fmtTime(G.seconds);
  el.resultCoin.textContent = first ? `金币 +${gain}（首通额外 +3）` : `金币 +${gain}`;
  el.btnResultNext.hidden = G.level >= LEVELS.length;

  openModal('modalResult');
}

/* ---------- 视图与弹窗 ---------- */

function openView(name) {
  el.viewMenu.hidden = name !== 'menu';
  el.viewGame.hidden = name !== 'game';
  el.btnBack.hidden = name === 'menu';
  el.hnTitle.textContent = '汉诺塔';
}

function openModal(id) {
  $(id).hidden = false;
  document.body.classList.add('modal-open');
}

function closeModal(id) {
  $(id).hidden = true;
  document.body.classList.remove('modal-open');
}

/* ---------- 事件接线 ---------- */

el.stage.addEventListener('click', (e) => {
  if (!G || G.over) return;
  const rect = el.stage.getBoundingClientRect();
  const peg = Math.floor((e.clientX - rect.left) / (rect.width / 3));
  tapPeg(Math.max(0, Math.min(2, peg)));
});

el.levelGrid.addEventListener('click', (e) => {
  const card = e.target.closest('.hn-level[data-level]');
  if (!card) return;
  startLevel(Number(card.dataset.level));
});

el.btnBack.addEventListener('click', () => {
  stopTimer();
  stopAuto();
  if (G) G.over = true;
  renderMenu();
  openView('menu');
});

el.btnUndo.addEventListener('click', undo);
el.btnRestart.addEventListener('click', () => {
  if (G) startLevel(G.level);
});
el.btnHint.addEventListener('click', hint);
el.btnAuto.addEventListener('click', toggleAuto);
el.btnHelp.addEventListener('click', () => openModal('modalHelp'));
el.btnHelpTop.addEventListener('click', () => openModal('modalHelp'));

el.btnResultMenu.addEventListener('click', () => {
  closeModal('modalResult');
  renderMenu();
  openView('menu');
});

el.btnResultRetry.addEventListener('click', () => {
  closeModal('modalResult');
  if (G) startLevel(G.level);
});

el.btnResultNext.addEventListener('click', () => {
  closeModal('modalResult');
  if (G && G.level < LEVELS.length) startLevel(G.level + 1);
});

document.querySelectorAll('[data-close]').forEach((node) => {
  node.addEventListener('click', () => closeModal(node.dataset.close));
});

const PEG_KEYS = { '1': 0, a: 0, '2': 1, s: 1, '3': 2, d: 2 };

window.addEventListener('keydown', (e) => {
  if (el.viewGame.hidden || !G || G.over) return;
  if (document.body.classList.contains('modal-open')) return;
  const key = e.key.toLowerCase();

  if (key in PEG_KEYS) {
    e.preventDefault();
    tapPeg(PEG_KEYS[key]);
    return;
  }
  if (key === 'escape' && G.picked) {
    G.picked = 0;
    paint();
    return;
  }
  if (key === 'u') {
    undo();
    return;
  }
  if (key === 'r') {
    startLevel(G.level);
  }
});

window.addEventListener('resize', () => {
  if (G && !el.viewGame.hidden) paint();
});

/* ---------- 初始化 ---------- */

/* 提示免费时藏掉顶栏价签，说明文案跟着改口径；HINT_FREE 改回 false，两处一起恢复收费 */
$('hintCost').textContent = String(HINT_COST);
$('hintCost').hidden = HINT_FREE;
if (!HINT_FREE) {
  $('helpHintNote').textContent = `「提示」花 ${HINT_COST} 枚，会说出当前局面下的最优下一步。`;
}

renderMenu();
updateCoins();
openView('menu');
