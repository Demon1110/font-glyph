/**
 * 分层体检：所有相对 import 都要解析得到，且不能反向依赖
 *
 * 规则表就是 README「分层规则」那一节的可执行版本：
 *
 *   core  ←  font  ←  ui  ←  tools / viewer / copybook / pinyin
 *
 * 跑法：node scripts/check-layers.mjs（CI 里是 npm run check:layers）
 * 退出码非 0 表示有跨层反向依赖或写错的路径。
 */

import { readFile, access, readdir } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCAN = ['src/js', 'api', 'scripts'];
const SKIP_DIR = new Set(['vendor', 'node_modules', '.git']);

async function walk(dir) {
  const out = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(ent.name)) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...await walk(abs));
    else if (/\.(m?js)$/.test(ent.name)) out.push(abs);
  }
  return out;
}

const LAYER = (rel) => {
  if (rel.startsWith('src/js/core/')) return 'core';
  if (rel.startsWith('src/js/font/')) return 'font';
  if (rel.startsWith('src/js/ui/')) return 'ui';
  if (rel.startsWith('src/js/tools/')) return 'tools';
  if (rel.startsWith('src/js/viewer/')) return 'viewer';
  if (rel.startsWith('src/js/copybook/')) return 'copybook';
  if (rel.startsWith('src/js/pinyin/')) return 'pinyin';
  return 'other';
};

// 每一层只允许往左看，不允许回头找更上层的模块
const ALLOW = {
  core: ['core'],
  font: ['core', 'font'],
  ui: ['core', 'font', 'ui'],
  tools: ['core', 'font', 'ui', 'tools'],
  viewer: ['core', 'font', 'ui', 'viewer'],
  copybook: ['core', 'font', 'ui', 'copybook', 'viewer'],
  pinyin: ['core', 'font', 'ui', 'pinyin'],
  other: ['core', 'font', 'ui', 'tools', 'viewer', 'copybook', 'pinyin']
};

const files = (await Promise.all(SCAN.map((d) => walk(path.join(ROOT, d))))).flat();
let bad = 0;

for (const abs of files) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  const src = await readFile(abs, 'utf8');

  // 静态 import / export from / 动态 import() 都扫，带 ?v= 的剥掉再解析
  const specs = [...src.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);

  for (const spec of specs) {
    const clean = spec.split('?')[0];
    if (!clean.startsWith('.')) continue;

    const target = path.relative(ROOT, path.resolve(path.dirname(abs), clean)).split(path.sep).join('/');
    try {
      await access(path.join(ROOT, target));
    } catch {
      console.log(`MISSING  ${rel}  ->  ${spec}`);
      bad++;
      continue;
    }

    const from = LAYER(rel);
    const to = LAYER(target);
    if (!ALLOW[from].includes(to)) {
      console.log(`LAYER    ${rel} (${from})  ->  ${target} (${to})`);
      bad++;
    }
  }
}

console.log(bad ? `problems: ${bad}` : `imports ok, layering ok (${files.length} files)`);
process.exit(bad ? 1 : 0);