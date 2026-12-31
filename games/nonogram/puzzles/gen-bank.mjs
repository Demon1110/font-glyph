/**
 * 数织内置关卡库生成器（Node 运行，可重复执行）。
 *
 * 20×20 ~ 100×100 每个正方形边长各预置 100 道题。仓库只存确定性种子，
 * 运行时由 nonogram-core 的 patternFromSeed 按固定算法还原图案，避免入库全量网格。
 * 行 / 列提示同样由页面 cluesOf 反推。
 *
 * 跑法：node games/nonogram/puzzles/gen-bank.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { patternFromSeed } from '../nonogram-core.js';

const HERE = dirname(fileURLToPath(import.meta.url));

const MIN_N = 20;
const MAX_N = 100;
const COUNT = 100;

/** 边长越大墨量略降：20×20 → 0.42，100×100 → 0.36 */
function densityFor(n) {
  return 0.42 - ((n - MIN_N) * 0.06) / (MAX_N - MIN_N);
}

const sizes = {};
for (let n = MIN_N; n <= MAX_N; n++) {
  const density = densityFor(n);
  const seeds = [];
  for (let i = 0; i < COUNT; i++) {
    const seed = n * 100000 + i + 1;
    // 还原一次，确认墨量落在合理区间（patternFromSeed 内部已做越界重试）
    const sol = patternFromSeed(n, n, density, seed);
    const ratio = sol.reduce((a, b) => a + b, 0) / sol.length;
    if (ratio < 0.18 || ratio > 0.62) throw new Error(`关卡种子越界 n=${n} i=${i} ratio=${ratio}`);
    seeds.push(seed);
  }
  sizes[String(n)] = { rows: n, cols: n, density: +density.toFixed(3), seeds };
}

const bank = { version: 1, count: COUNT, minN: MIN_N, maxN: MAX_N, sizes };
mkdirSync(HERE, { recursive: true });
writeFileSync(join(HERE, 'banks.json'), JSON.stringify(bank), 'utf8');
console.log(`内置题库：${MIN_N}~${MAX_N} 共 ${Object.keys(sizes).length} 个边长 × ${COUNT} 关 -> banks.json`);
