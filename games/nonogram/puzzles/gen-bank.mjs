/**
 * 数织内置关卡库生成器（Node 运行，可重复执行）。
 *
 * 大棋盘（30×30 / 40×40）不做唯一解证明，改为预置 100 道确定性图案写进 JSON，
 * 页面运行时按关卡编号取题。答案以扁平 0/1 字符串存储，行 / 列提示由页面 cluesOf 反推。
 *
 * 跑法：node games/nonogram/puzzles/gen-bank.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const TIERS = [
  { key: 'dashi', rows: 30, cols: 30, density: 0.40, seed: 1101 },
  { key: 'wangzhe', rows: 40, cols: 40, density: 0.38, seed: 2202 }
];

const COUNT = 100;
const RATIO_MIN = 0.18;
const RATIO_MAX = 0.62;

/** 可复现的 32 位伪随机数发生器 */
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePuzzle(rows, cols, density, seed) {
  const total = rows * cols;
  for (let attempt = 0; attempt < 60; attempt++) {
    const rnd = mulberry32(seed + attempt * 7919);
    let filled = 0;
    const bits = new Array(total);
    for (let i = 0; i < total; i++) {
      const on = rnd() < density ? 1 : 0;
      bits[i] = on;
      filled += on;
    }
    const ratio = filled / total;
    if (ratio >= RATIO_MIN && ratio <= RATIO_MAX) {
      return { solution: bits.join('') };
    }
  }
  // 兜底：理论上不会走到；返回最后一次图案
  const rnd = mulberry32(seed);
  const bits = new Array(total);
  for (let i = 0; i < total; i++) bits[i] = rnd() < density ? 1 : 0;
  return { solution: bits.join('') };
}

for (const tier of TIERS) {
  const puzzles = [];
  for (let i = 0; i < COUNT; i++) {
    puzzles.push(makePuzzle(tier.rows, tier.cols, tier.density, tier.seed + i * 131));
  }
  const bank = {
    key: tier.key,
    rows: tier.rows,
    cols: tier.cols,
    count: puzzles.length,
    puzzles
  };
  const out = join(HERE, `${tier.key}-${tier.rows}.json`);
  mkdirSync(HERE, { recursive: true });
  writeFileSync(out, JSON.stringify(bank), 'utf8');
  console.log(`${tier.key} ${tier.rows}×${tier.cols}: ${puzzles.length} 关 -> ${out}`);
}
