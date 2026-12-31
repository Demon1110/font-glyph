// games/nonogram/nonogram-core.js 的 node 断言测试：出题、提示、完成判定、时间格式化。跑法：node tests/nonogram.test.mjs
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeClues,
  buildPuzzle,
  generatePuzzle,
  cluesOf,
  patternFromSeed,
  rowSolved,
  colSolved,
  autoCrossSolved,
  isSolved,
  fmtTime
} from '../games/nonogram/nonogram-core.js';

let pass = 0;
const fail = [];
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail.push(name); console.log(`FAIL ${name}${extra ? ' -> ' + JSON.stringify(extra) : ''}`); }
};
const eq = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

/* 1. 提示计算 */
eq('连续段合并', computeClues([1, 1, 0, 1, 0, 0, 1, 1, 1]), [2, 1, 3]);
eq('全空返回 0', computeClues([0, 0, 0]), [0]);
eq('全满返回长度', computeClues([1, 1, 1, 1]), [4]);
eq('首尾分段', computeClues([1, 0, 1, 1, 0, 1]), [1, 2, 1]);

/* 2. 出题：墨量区间、非空非满 */
{
  // 固定伪随机，保证可复现
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (const [rows, cols, density] of [[5, 5, .55], [15, 15, .45], [40, 40, .38], [100, 100, .45]]) {
    const sol = buildPuzzle(rows, cols, density, rnd);
    const filled = sol.reduce((a, b) => a + b, 0);
    const ratio = filled / sol.length;
    ok(`${rows}×${cols} 墨量在区间内`, ratio >= 0.12 && ratio <= 0.7, { ratio });
    ok('不是全空', filled > 0);
    ok('不是全满', filled < sol.length);
  }
}

/* 3. 提示与答案一致 */
{
  const sol = Uint8Array.from([
    1, 1, 0, 1, 0,
    0, 0, 1, 1, 1,
    1, 0, 0, 0, 1,
    0, 1, 1, 0, 0,
    1, 1, 1, 1, 0
  ]);
  const cols = 5, rows = 5;
  const rowClues = [];
  const colClues = [];
  for (let y = 0; y < rows; y++) {
    const line = [];
    for (let x = 0; x < cols; x++) line.push(sol[y * cols + x]);
    rowClues.push(computeClues(line));
  }
  for (let x = 0; x < cols; x++) {
    const line = [];
    for (let y = 0; y < rows; y++) line.push(sol[y * cols + x]);
    colClues.push(computeClues(line));
  }
  eq('行提示', rowClues, [[2, 1], [3], [1, 1], [2], [4]]);
  eq('列提示', colClues, [[1, 1, 1], [1, 2], [1, 2], [2, 1], [2]]);
}

/* 4. 完成判定 */
{
  const sol = Uint8Array.from([1, 0, 1, 1, 0, 1]);
  const player = Uint8Array.from([1, 0, 1, 1, 0, 1]);
  ok('完全一致判过关', isSolved(sol, player));

  player[1] = 1; // 错填一个空格
  ok('多填一格判未过关', !isSolved(sol, player));

  const cols = 2, rows = 3;
  const p2 = Uint8Array.from([1, 0, 0, 1, 0, 1]);
  ok('行判定：首行已完成', rowSolved(sol, p2, cols, 0));
  ok('行判定：次行未完成', !rowSolved(sol, p2, cols, 1));
  ok('列判定：首列未完成', !colSolved(sol, p2, cols, rows, 0));
  ok('列判定：次列已完成', colSolved(sol, p2, cols, rows, 1));
}

/* 4b. 已完成行 / 列自动打叉 */
{
  const sol = Uint8Array.from([1, 0, 1, 0, 1, 0]); // 2 行 3 列
  const player = Uint8Array.from([1, 0, 1, 0, 0, 0]);
  const changed = autoCrossSolved(sol, player, 3, 2);
  ok('自动打叉有改动', changed);
  eq('完成行列剩余空格自动打叉', Array.from(player), [1, 2, 1, 2, 0, 2]);

  // 问号被替换成叉号，已有标记不被覆盖
  const p2 = Uint8Array.from([1, 3, 1, 0, 0, 0]);
  autoCrossSolved(sol, p2, 3, 2);
  eq('问号转叉号', Array.from(p2), [1, 2, 1, 2, 0, 2]);

  // 全盘未完成时不改动
  const p3 = Uint8Array.from([0, 0, 0, 0, 0, 0]);
  const ch3 = autoCrossSolved(sol, p3, 3, 2);
  ok('全空时不改动', !ch3);
  eq('全空保持原样', Array.from(p3), [0, 0, 0, 0, 0, 0]);
}

/* 4c. 唯一解出题 */
{
  const sol = Uint8Array.from([1, 0, 1, 0, 1, 0]); // 2 行 3 列
  const { rowClues, colClues } = cluesOf(sol, 2, 3);
  eq('线索汇总：行', rowClues, [[1, 1], [1]]);
  eq('线索汇总：列', colClues, [[1], [1], [1]]);

  // 无求解器：直接返回随机图案
  const plain = generatePuzzle(5, 5, 0.5);
  ok('无求解器返回 25 格', plain.length === 25);

  // 求解器全部否决：退回最后一个随机图案
  const reject = () => ({ status: 'multi' });
  const fb = generatePuzzle(6, 6, 0.5, { solver: reject, maxAttempts: 5 });
  ok('全否决退回随机图案', fb.length === 36);

  // 求解器认可第一个：直接采用
  const accept = () => ({ status: 'solved' });
  const one = generatePuzzle(4, 4, 0.5, { solver: accept, maxAttempts: 3 });
  ok('认可时返回图案', one.length === 16);

  // 注入可复现 rnd
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const fixed = generatePuzzle(5, 5, 0.5, { rnd });
  ok('注入 rnd 可复现长度', fixed.length === 25);
}

/* 4d. 内置关卡库校验：20~100 每个边长 100 个种子，还原图案可复现、墨量与线索维度合法 */
{
  const bankDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'games', 'nonogram', 'puzzles');
  const bank = JSON.parse(readFileSync(join(bankDir, 'banks.json'), 'utf8'));
  const sizes = Object.keys(bank.sizes).map(Number).sort((a, b) => a - b);
  eq('内置边长数量为 81', sizes.length, 81);
  eq('最小边长 20', sizes[0], 20);
  eq('最大边长 100', sizes[sizes.length - 1], 100);

  let badSeeds = 0;
  let badRatio = 0;
  let badClue = 0;
  let badDeterminism = 0;
  for (const n of sizes) {
    const entry = bank.sizes[String(n)];
    if (entry.seeds.length !== 100) badSeeds++;
    for (const seed of entry.seeds) {
      const sol = patternFromSeed(n, n, entry.density, seed);
      const again = patternFromSeed(n, n, entry.density, seed);
      if (sol.some((v, i) => v !== again[i])) badDeterminism++;
      const ratio = sol.reduce((a, b) => a + b, 0) / sol.length;
      if (ratio < 0.18 || ratio > 0.62) badRatio++;
      const { rowClues, colClues } = cluesOf(sol, n, n);
      if (rowClues.length !== n || colClues.length !== n) badClue++;
    }
  }
  ok('每个边长均为 100 个种子', badSeeds === 0, { badSeeds });
  ok('种子还原结果可复现', badDeterminism === 0, { badDeterminism });
  ok('还原图案墨量均在区间', badRatio === 0, { badRatio });
  ok('行 / 列线索维度一致', badClue === 0, { badClue });
}

/* 5. 时间格式化 */
eq('0 秒', fmtTime(0), '00:00');
eq('个位秒', fmtTime(7), '00:07');
eq('满分秒', fmtTime(65), '01:05');
eq('超过一小时', fmtTime(3725), '62:05');
eq('负数兜底', fmtTime(-3), '00:00');

console.log(fail.length ? `\nproblems: ${fail.length}` : `\nall ok (${pass})`);
process.exit(fail.length ? 1 : 0);
