// games/hanoi/hanoi-core.js 的 node 断言测试：规则、最优步数、解法序列的正确性与最优性。跑法：node tests/hanoi.test.mjs
import {
  GOAL,
  newState,
  topDisk,
  stackOf,
  canMove,
  applyMove,
  optimalSteps,
  isSolved,
  solve,
  scramble,
  distanceTo,
  nextMove,
  starsFor,
  coinReward,
  fmtTime
} from '../games/hanoi/hanoi-core.js';

let pass = 0;
const fail = [];
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail.push(name); console.log(`FAIL ${name}${extra ? ' -> ' + JSON.stringify(extra) : ''}`); }
};
const eq = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

/* 1. 基本规则 */

eq('最少步数 2^n-1', [1, 2, 3, 10].map(optimalSteps), [1, 3, 7, 1023]);

{
  const pos = newState(3);
  eq('初始局面顶盘是 1 号', topDisk(pos, 0), 1);
  eq('空柱顶盘为 0', topDisk(pos, 1), 0);
  eq('起始柱从底到顶 3,2,1', stackOf(pos, 0), [3, 2, 1]);
  ok('1 号盘可以搬到空柱', canMove(pos, 0, 1));
  ok('原地搬不合法', !canMove(pos, 0, 0));
  ok('空柱搬不合法', !canMove(pos, 1, 2));

  eq('搬 1 号盘返回盘号', applyMove(pos, 0, 1), 1);
  eq('搬完后 1 号盘在 1 号柱', pos[1], 1);
  ok('大盘压不到小盘', !canMove(pos, 0, 1), { pos: Array.from(pos) });
  ok('小盘可以压到大盘上', canMove(pos, 1, 0));
}

/* 2. 初始局面解法：步数正确、每步合法、终点正确 */

for (let n = 1; n <= 8; n++) {
  const pos = newState(n);
  const seq = solve(pos);
  ok(`${n} 盘解法长度 = 2^n-1`, seq.length === optimalSteps(n), { got: seq.length });

  const sim = newState(n);
  let legal = true;
  for (const [from, to, disk] of seq) {
    if (topDisk(sim, from) !== disk) { legal = false; break; }
    if (!canMove(sim, from, to)) { legal = false; break; }
    applyMove(sim, from, to);
  }
  ok(`${n} 盘解法每步合法`, legal);
  ok(`${n} 盘解法走到终点`, isSolved(sim, GOAL));
  ok(`${n} 盘解法没有改动传入局面`, isSolved(pos, 0));
}

/* 3. 任意局面下的解法都必须是最优的：拿 BFS 穷举所有 3^n 个局面对照 */

function encode(pos, n) {
  let k = 0;
  for (let d = 1; d <= n; d++) k = k * 3 + pos[d];
  return k;
}

function decode(k, n) {
  const pos = new Uint8Array(n + 1);
  for (let d = n; d >= 1; d--) {
    pos[d] = k % 3;
    k = (k - pos[d]) / 3;
  }
  return pos;
}

function bfsDist(n) {
  const total = 3 ** n;
  const dist = new Int32Array(total).fill(-1);
  const start = new Uint8Array(n + 1).fill(GOAL);
  start[0] = 0;
  const queue = [encode(start, n)];
  dist[queue[0]] = 0;

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const pos = decode(cur, n);
    for (let from = 0; from < 3; from++) {
      for (let to = 0; to < 3; to++) {
        if (!canMove(pos, from, to)) continue;
        const next = pos.slice();
        applyMove(next, from, to);
        const k = encode(next, n);
        if (dist[k] === -1) {
          dist[k] = dist[cur] + 1;
          queue.push(k);
        }
      }
    }
  }
  return dist;
}

for (const n of [2, 3, 4]) {
  const dist = bfsDist(n);
  let bad = 0;
  let checked = 0;
  let firstBad = null;
  for (let k = 0; k < 3 ** n; k++) {
    const pos = decode(k, n);
    const seq = solve(pos, GOAL);
    checked++;
    if (seq.length !== dist[k]) {
      bad++;
      if (!firstBad) firstBad = { pos: Array.from(pos), got: seq.length, want: dist[k] };
    }
  }
  ok(`${n} 盘全部 ${checked} 个局面解法都等于最短路`, bad === 0, firstBad);
}

/* 4. 已经归位的局面没有下一步 */

{
  const pos = newState(2);
  applyMove(pos, 0, 1);
  applyMove(pos, 0, 2);
  applyMove(pos, 1, 2);
  ok('归位后 isSolved 为真', isSolved(pos, GOAL));
  eq('归位后没有下一步', nextMove(pos, GOAL), null);
}

/* 5. 评星、金币、时间 */

eq('踩最少步数三星', starsFor(7, 7), 3);
eq('多 1 步两星', starsFor(8, 7), 2);
eq('多 15% 以内两星', starsFor(80, 70), 2);
eq('超出 15% 一星', starsFor(90, 70), 1);
eq('金币 3/2/1 星对应 6/4/2', [3, 2, 1].map(coinReward), [6, 4, 2]);
eq('时间补零', [fmtTime(0), fmtTime(9), fmtTime(75), fmtTime(3675)], ['00:00', '00:09', '01:15', '1:01:15']);

/* 6. 残局打散：同一 seed 每次一样、局面合法、解法最优且能还原 */

{
  const a = scramble(5, 100, 20);
  const b = scramble(5, 100, 20);
  const c = scramble(5, 101, 20);
  eq('同一 seed 打散出同一局面', Array.from(a), Array.from(b));
  ok('不同 seed 打散出不同局面', JSON.stringify(Array.from(a)) !== JSON.stringify(Array.from(c)));

  // 每根柱子上的盘必须从底到顶依次变小（合法局面）
  const legal = (pos, n) => {
    for (let peg = 0; peg < 3; peg++) {
      let last = Infinity;
      for (const d of stackOf(pos, peg)) {
        if (d >= last) return false;
        last = d;
      }
    }
    return pos[0] === 0 && pos.length === n + 1;
  };

  let allLegal = true;
  let allSolved = true;
  let allExact = true;
  let firstBad = null;
  for (const [n, steps] of [[1, 1], [2, 3], [3, 7], [4, 14], [6, 12], [8, 30], [10, 60], [12, 118]]) {
    const pos = scramble(n, n * 31 + steps, steps);
    if (!legal(pos, n)) { allLegal = false; firstBad = firstBad || { n, steps, pos: Array.from(pos) }; continue; }

    const seq = solve(pos, GOAL);
    const sim = pos.slice();
    let okPath = true;
    for (const [from, to, disk] of seq) {
      if (topDisk(sim, from) !== disk || !canMove(sim, from, to)) { okPath = false; break; }
      applyMove(sim, from, to);
    }
    if (!okPath || !isSolved(sim, GOAL)) allSolved = false;
    if (seq.length !== steps) allExact = false; // 造的时候就是按 steps 步拆出来的
  }
  ok('打散出来的都是合法局面', allLegal, firstBad);
  ok('残局解法走得到终点', allSolved);
  ok('残局最少步数正好是设定的步数', allExact);

  // 超过 2^n − 1 的步数按满盘上限收，别造出不可能的局面
  eq('步数上限收在 2^n − 1', distanceTo(scramble(3, 5, 99), GOAL), 7);
  eq('步数 0 就是已经还原', distanceTo(scramble(4, 5, 0), GOAL), 0);

  // distanceTo 只是「数一数」，得和 solve() 的长度处处一致
  for (const n of [2, 3, 4, 5]) {
    let bad = null;
    for (let k = 0; k < 3 ** n; k++) {
      const pos = decode(k, n);
      const got = distanceTo(pos, GOAL);
      if (got !== solve(pos, GOAL).length) { bad = { n, pos: Array.from(pos), got }; break; }
    }
    ok(`${n} 盘 distanceTo 与 solve 长度一致`, bad === null, bad);
  }

  // 残局最短路照样得等于 BFS：拿 3 盘、4 盘各抽几个打散局面与 BFS 距离对照
  for (const n of [3, 4]) {
    const dist = bfsDist(n);
    let bad = null;
    for (const seed of [7, 13, 29, 41, 86]) {
      for (const steps of [1, 3, 6, 2 ** n - 1]) {
        const pos = scramble(n, seed, steps);
        const seq = solve(pos, GOAL);
        if (seq.length !== dist[encode(pos, n)]) {
          bad = { n, seed, steps, got: seq.length, want: dist[encode(pos, n)], pos: Array.from(pos) };
          break;
        }
      }
      if (bad) break;
    }
    ok(`${n} 盘残局解法等于 BFS 最短路`, bad === null, bad);
  }
}

/* 汇总 */

console.log(`\n${pass} passed, ${fail.length} failed`);
if (fail.length) {
  console.log(fail.join('\n'));
  process.exit(1);
}
