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

/* 汇总 */

console.log(`\n${pass} passed, ${fail.length} failed`);
if (fail.length) {
  console.log(fail.join('\n'));
  process.exit(1);
}
