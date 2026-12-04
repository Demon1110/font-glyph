/**
 * 校验 fonts.json 里每一款字体都能被 opentype.js 正常解析。
 *
 * 用途：转 WOFF 之后跑一遍，确认字形数 / cmap 数与源 TTF 一致，
 * 避免出现「文件在、浏览器却解析失败」这种只有用户才能发现的问题。
 *
 * 用法：
 *   node scripts/verify_woff.js            # 以仓库根目录为基准
 *   node scripts/verify_woff.js --strict   # 同时比对同名 TTF 的字形数
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const opentype = require(path.join(ROOT, 'src/js/vendor/opentype.min.js'));

const strict = process.argv.includes('--strict');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'fonts/fonts.json'), 'utf8'));

function parse(relPath) {
  const p = path.join(ROOT, relPath.replace(/^\.\//, ''));
  if (!fs.existsSync(p)) return { err: '文件不存在' };
  const buf = fs.readFileSync(p);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const t0 = Date.now();
  try {
    const font = opentype.parse(ab);
    return {
      glyphs: font.glyphs.length,
      cmap: Object.keys(font.tables.cmap.glyphIndexMap || {}).length,
      ms: Date.now() - t0,
      size: buf.length
    };
  } catch (e) {
    return { err: e.message, ms: Date.now() - t0, size: buf.length };
  }
}

let bad = 0;
let total = 0;
let big = 0;

manifest.fonts.forEach((f) => {
  total += f.size || 0;
  const r = parse(f.path);
  if (r.err) {
    bad++;
    console.log(`[失败] ${f.name}  ${f.file}  → ${r.err}`);
    return;
  }
  let line = `${f.name.padEnd(20)} ${String(r.glyphs).padStart(6)} 字形 / ${String(r.cmap).padStart(5)} 字符  ${r.ms} ms`;
  if (strict && /\.woff$/.test(f.file)) {
    const ttf = parse(f.path.replace(/\.woff$/, '.ttf'));
    if (ttf.err) line += `  [源 TTF 缺失]`;
    else if (ttf.glyphs !== r.glyphs || ttf.cmap !== r.cmap) {
      bad++;
      line += `  <== 与 TTF 不一致 (${ttf.glyphs}/${ttf.cmap})`;
    }
  }
  console.log(line);
});

console.log(`\n共 ${manifest.fonts.length} 款，总体积 ${(total / 1024 / 1024).toFixed(2)} MB，异常 ${bad} 款`);
process.exit(bad ? 1 : 0);
