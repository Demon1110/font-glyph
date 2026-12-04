/**
 * 字体子集打包：把一批码点重新写成一个小的 TrueType 文件。
 *
 * 真正干活的 _toQuadratic / _buildTtf 本来长在查看器的原型上，这里借一个空壳类
 * 把它们装进来直接用，避免两份写出逻辑各改各的。
 */

import { installExport } from '../viewer/export.js';
import { installTtf } from '../viewer/ttf.js';

class Shell {}
installExport(Shell);
installTtf(Shell);
const shell = new Shell();

/**
 * @param {opentype.Font} font 源字体
 * @param {number[]} cps 需要的码点（已去重、已排序）
 * @param {{family?: string}} opts
 * @returns {{buffer: ArrayBuffer, family: string, mapped: number[], missing: number[], blank: number[]}}
 */
export function buildSubset(font, cps, opts = {}) {
  const upm = font.unitsPerEm || 1000;
  const cmap = font.tables.cmap.glyphIndexMap || {};
  const glyphs = [];
  const mapped = [];
  const missing = [];
  const blank = [];

  for (const cp of cps) {
    const gid = cmap[cp];
    if (gid === undefined) { missing.push(cp); continue; }
    const src = font.glyphs.get(gid);
    // 用 font 单位（y 向上）的 path，不能用 getPath()：那是屏幕坐标，写进 glyf 会上下翻
    const path = src && src.path ? shell._toQuadratic(src.path) : new opentype.Path();
    if (!path.commands.length) blank.push(cp);
    glyphs.push({ cp, adv: Math.round((src && src.advanceWidth) || upm), path });
    mapped.push(cp);
  }

  if (!glyphs.length) throw new Error('这些字在选中字体里一个都没有');

  const family = opts.family || '字体 子集';
  const buffer = shell._buildTtf({
    upm,
    ascender: Math.round(font.ascender || upm * 0.88),
    descender: Math.round(font.descender || -upm * 0.12),
    family,
    glyphs
  });
  return { buffer, family, mapped, missing, blank };
}
