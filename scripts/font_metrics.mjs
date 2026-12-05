/**
 * 命令行看字体画像：把字体文件丢进来，打印 DNA 概况与六项风格指标。
 *
 *   node scripts/font_metrics.mjs fonts/方正小篆体.woff api/ref/sans-sc.ttf
 *
 * 用途是校验 font/font-profile.js 里那些归一区间：改判据之前先看一批字体的实际分布。
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
globalThis.self = globalThis;
const opentype = (await import(pathToFileURL(resolve(root, 'src/js/vendor/opentype.min.js')).href)).default
  || globalThis.opentype;
const { fontDNA, dnaScore, styleMetrics } = await import(pathToFileURL(resolve(root, 'src/js/font/font-profile.js')).href);

const files = process.argv.slice(2);
if (!files.length) {
  console.error('用法：node scripts/font_metrics.mjs <字体文件...>');
  process.exit(1);
}

const profiles = [];
for (const f of files) {
  const buf = await readFile(f);
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const name = (font.names.fullName && (font.names.fullName.zh || font.names.fullName.en)) || f;
  const dna = fontDNA(font);
  const m = styleMetrics(font);
  profiles.push({ name, dna });
  console.log(`\n${name}  (${f})`);
  if (!m) { console.log('  样字全缺，算不出风格指标'); continue; }
  console.log(`  样字 ${dna.keys.length} 个，upm ${font.unitsPerEm}`);
  console.log('  原始：' + Object.entries(m.raw).map(([k, v]) => `${k}=${v.toFixed(3)}`).join('  '));
  console.log('  百分：' + Object.entries(m.score).map(([k, v]) => `${k}=${v}`).join('  '));
  console.log('  判词：' + Object.values(m.words).join(' · '));
}

if (profiles.length > 1) {
  console.log('\n两两 DNA 相似度：');
  for (let i = 0; i < profiles.length; i++) {
    for (let j = i + 1; j < profiles.length; j++) {
      const r = dnaScore(profiles[i].dna, profiles[j].dna);
      console.log(`  ${profiles[i].name} × ${profiles[j].name} = ${r.score}  （共用 ${r.used} 字）`);
    }
  }
}