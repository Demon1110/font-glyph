/**
 * 汉诺塔规则内核：纯数据、无 DOM，浏览器与 Node 共用
 *
 * 局面用 pos 表示：pos[disk] = 柱子下标（0 / 1 / 2），disk 从 1（最小盘）到 n（最大盘），
 * pos[0] 不参与运算。柱子 0 = 起点，1 = 中转，2 = 终点。
 *
 * 最优解法不用 BFS：要动第 k 号盘，1 ~ k-1 号盘必须已经叠在另一根柱子上，
 * 所以「把 1~k 叠到目标柱」的递归过程本身就是最短路（汉诺塔状态图是连通的，
 * 任意合法局面都适用），见 solve()。
 */

/** 终点柱下标 */
export const GOAL = 2;

/** 柱子名字，提示文案与界面共用 */
export const PEG_NAMES = ['起点', '中转', '终点'];

/** 初始局面：n 个盘全在起点柱 */
export function newState(n) {
  return new Uint8Array(n + 1);
}

/** 某根柱子上最上面的盘号，空柱返回 0（盘号由小到大，最小的第一个撞见） */
export function topDisk(pos, peg) {
  for (let d = 1; d < pos.length; d++) if (pos[d] === peg) return d;
  return 0;
}

/** 这根柱子上从底到顶的盘号，供渲染用 */
export function stackOf(pos, peg) {
  const out = [];
  for (let d = pos.length - 1; d >= 1; d--) if (pos[d] === peg) out.push(d);
  return out;
}

/** 一步是否合法：源柱非空，且目标柱为空或顶盘比要搬的盘大 */
export function canMove(pos, from, to) {
  if (from === to) return false;
  const d = topDisk(pos, from);
  if (!d) return false;
  const top = topDisk(pos, to);
  return top === 0 || d < top;
}

/** 就地搬一个盘，返回搬走的盘号；不合法返回 0 且不改动局面 */
export function applyMove(pos, from, to) {
  if (!canMove(pos, from, to)) return 0;
  const d = topDisk(pos, from);
  pos[d] = to;
  return d;
}

/** n 个盘的理论最少步数 2^n - 1 */
export function optimalSteps(n) {
  return 2 ** n - 1;
}

/** 可复现的伪随机（mulberry32），残局打散用 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 从当前局面走到目标塔还得几步（就是 solve() 的长度，但只算数、不生成步序）。
 * 递归结构与 solve() 一致：搬第 k 号盘之前，1~k-1 必须先整体叠到另一根柱子。
 */
export function distanceTo(pos, target = GOAL) {
  const dist = (k, t) => {
    if (k === 0) return 0;
    const p = pos[k];
    if (p === t) return dist(k - 1, t);
    return dist(k - 1, 3 - p - t) + 1 + 2 ** (k - 1) - 1;
  };
  return dist(pos.length - 1, target);
}

/**
 * 造一副「离还原正好 steps 步」的残局。
 *
 * 顺着状态图往外走是走不动的（距离 1 的局面常常没有距离 2 的邻居），
 * 所以反过来按距离拆：让 1~m 号盘还原到 t 柱要 k 步，
 * - k < 2^(m-1)：m 号盘只能已经落在 t 上，剩下的步数全花在 1~m-1 上；
 * - 否则：m 号盘落在另外两根柱子之一 p，1~m-1 先得整体叠到剩下那根 aux，
 *   再花 1 步搬 m、2^(m-1)-1 步把塔叠回去，于是 k 减去 2^(m-1)，目标换成 aux。
 * 逐层往下拆到 1 号盘，局面就定下来了；同一个 seed 每次都得到同一副残局。
 */
export function scramble(n, seed, steps) {
  const rnd = mulberry32(seed);
  const pos = new Uint8Array(n + 1);
  let k = Math.max(0, Math.min(Math.floor(steps), optimalSteps(n)));
  let t = GOAL;

  for (let m = n; m >= 1; m--) {
    const half = 2 ** (m - 1);
    if (k < half) {
      pos[m] = t;
      continue;
    }
    const p = t === 0 ? (rnd() < 0.5 ? 1 : 2) : t === 1 ? (rnd() < 0.5 ? 0 : 2) : (rnd() < 0.5 ? 0 : 1);
    pos[m] = p;
    k -= half;
    t = 3 - p - t;
  }
  return pos;
}

/** 是否已经全部落到终点柱 */
export function isSolved(pos, target = GOAL) {
  for (let d = 1; d < pos.length; d++) if (pos[d] !== target) return false;
  return true;
}

/**
 * 从当前局面走到「1~n 全部叠在 target 柱」的最优移动序列
 * @returns {Array<[number, number, number]>} [[源柱, 目标柱, 盘号], ...]
 */
export function solve(pos, target = GOAL) {
  const work = pos.slice();
  const out = [];

  const tower = (k, t) => {
    if (k === 0) return;
    const p = work[k];
    if (p === t) {
      tower(k - 1, t);
      return;
    }
    // 想把 k 号盘搬到 t，1~k-1 必须先整体挪到剩下那根柱子
    const aux = 3 - p - t;
    tower(k - 1, aux);
    out.push([p, t, k]);
    work[k] = t;
    tower(k - 1, t);
  };

  tower(pos.length - 1, target);
  return out;
}

/** 当前局面下的下一步最优走法，已解决返回 null */
export function nextMove(pos, target = GOAL) {
  const seq = solve(pos, target);
  return seq.length ? seq[0] : null;
}

/** 星级：踩到最少步数是三星，多花 15%（至少 2 步）以内两星，其余一星 */
export function starsFor(steps, optimal) {
  if (steps <= optimal) return 3;
  if (steps <= optimal + Math.max(2, Math.round(optimal * 0.15))) return 2;
  return 1;
}

/** 过关金币：三星 6 枚、两星 4 枚、一星 2 枚 */
export function coinReward(stars) {
  return stars === 3 ? 6 : stars === 2 ? 4 : 2;
}

/** 秒数 → mm:ss（超过一小时补成 h:mm:ss） */
export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const pad = (v) => String(v).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return h ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}
