/**
 * 数织纯逻辑：出题、行列提示计算、完成判定、时间格式化。
 * 不碰 DOM，浏览器页面与 Node 单测共用这一份实现。
 */

/** 一条 0/1 线 → 连续填色段长提示；全空返回 [0] */
export function computeClues(line) {
  const runs = [];
  let c = 0;
  for (const v of line) {
    if (v) {
      c++;
    } else if (c) {
      runs.push(c);
      c = 0;
    }
  }
  if (c) runs.push(c);
  return runs.length ? runs : [0];
}

/**
 * 按密度随机生成答案图案；重试保证墨量落在 12% ~ 70% 区间，避免全空 / 全满。
 * rnd 可注入便于测试复现，默认 Math.random。
 */
export function buildPuzzle(rows, cols, density, rnd = Math.random) {
  const total = rows * cols;
  for (let t = 0; t < 40; t++) {
    const sol = new Uint8Array(total);
    let filled = 0;
    for (let i = 0; i < total; i++) {
      if (rnd() < density) {
        sol[i] = 1;
        filled++;
      }
    }
    const ratio = filled / total;
    if (ratio >= 0.12 && ratio <= 0.7) return sol;
  }
  // 兜底：棋盘格，保证不是全空 / 全满
  const sol = new Uint8Array(total);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if ((x + y) % 2 === 0) sol[y * cols + x] = 1;
    }
  }
  return sol;
}

/** 可复现的 32 位伪随机数发生器（mulberry32），同一 seed 序列固定 */
export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 由种子还原一道内置题答案；墨量落在 18%~62% 区间，越界则换下一个派生种子重试。
 * 与题库生成脚本共用本函数，保证运行时还原出的图案与入库时一致。
 */
export function patternFromSeed(rows, cols, density, seed) {
  const total = rows * cols;
  for (let attempt = 0; attempt < 60; attempt++) {
    const rnd = mulberry32((seed + attempt * 7919) | 0);
    const sol = new Uint8Array(total);
    let filled = 0;
    for (let i = 0; i < total; i++) {
      const on = rnd() < density ? 1 : 0;
      sol[i] = on;
      filled += on;
    }
    if (filled / total >= 0.18 && filled / total <= 0.62) return sol;
  }
  const rnd = mulberry32(seed | 0);
  const sol = new Uint8Array(total);
  for (let i = 0; i < total; i++) sol[i] = rnd() < density ? 1 : 0;
  return sol;
}

/** 由答案图案反推全部行列线索；空线索归一为 []（solvePuzzle 不认 [0]） */
export function cluesOf(solution, rows, cols) {
  const rowClues = [];
  for (let y = 0; y < rows; y++) {
    const line = Array.from(solution.subarray(y * cols, y * cols + cols));
    const c = computeClues(line);
    rowClues.push(c.length === 1 && c[0] === 0 ? [] : c);
  }
  const colClues = [];
  for (let x = 0; x < cols; x++) {
    const line = [];
    for (let y = 0; y < rows; y++) line.push(solution[y * cols + x]);
    const c = computeClues(line);
    colClues.push(c.length === 1 && c[0] === 0 ? [] : c);
  }
  return { rowClues, colClues };
}

/**
 * 出题：随机生成图案，并用注入的求解器校验唯一解。
 * solver(rowClues, colClues) → { status }，status === 'solved' 视为唯一解。
 * 未传 solver（大棋盘不做唯一解证明）或重试 maxAttempts 次仍未证明唯一时，退回最后一个随机图案。
 */
export function generatePuzzle(rows, cols, density, opts = {}) {
  const rnd = opts.rnd || Math.random;
  const maxAttempts = opts.maxAttempts || 24;
  const solver = opts.solver || null;
  let fallback = null;
  for (let t = 0; t < maxAttempts; t++) {
    const sol = buildPuzzle(rows, cols, density, rnd);
    fallback = sol;
    if (!solver) return sol;
    const { rowClues, colClues } = cluesOf(sol, rows, cols);
    const res = solver(rowClues, colClues);
    if (res && res.status === 'solved') return sol;
  }
  return fallback;
}

/** 某一行是否已与答案一致（只认填色，叉号 / 问号不影响） */
export function rowSolved(solution, player, cols, y) {
  for (let x = 0; x < cols; x++) {
    const i = y * cols + x;
    if ((player[i] === 1) !== !!solution[i]) return false;
  }
  return true;
}

/** 某一列是否已与答案一致 */
export function colSolved(solution, player, cols, rows, x) {
  for (let y = 0; y < rows; y++) {
    const i = y * cols + x;
    if ((player[i] === 1) !== !!solution[i]) return false;
  }
  return true;
}

/**
 * 已完成的行 / 列：把答案为 0、尚未标记的格子自动打成叉号（2）。
 * 填色（1）与已有叉号（2）不动；问号（3）会被替换成叉号。直接改 player，返回是否有改动。
 */
export function autoCrossSolved(solution, player, cols, rows) {
  let changed = false;
  const mark = (i) => {
    if (solution[i] === 0 && player[i] !== 1 && player[i] !== 2) {
      player[i] = 2;
      changed = true;
    }
  };
  for (let y = 0; y < rows; y++) {
    if (!rowSolved(solution, player, cols, y)) continue;
    for (let x = 0; x < cols; x++) mark(y * cols + x);
  }
  for (let x = 0; x < cols; x++) {
    if (!colSolved(solution, player, cols, rows, x)) continue;
    for (let y = 0; y < rows; y++) mark(y * cols + x);
  }
  return changed;
}

/** 全盘是否过关：填色集合与答案完全一致 */
export function isSolved(solution, player) {
  for (let i = 0; i < solution.length; i++) {
    if ((player[i] === 1) !== !!solution[i]) return false;
  }
  return true;
}

/** 秒 → mm:ss */
export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
