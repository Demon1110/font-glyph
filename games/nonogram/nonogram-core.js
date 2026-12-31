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
