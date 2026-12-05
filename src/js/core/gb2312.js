/**
 * GB2312 字符表
 *
 * 用浏览器 / Node 自带的 gbk 解码表现取，不额外带数据文件。
 * 字体体检的覆盖率统计、反混淆的候选池都靠它，所以放在 core 里，不进 window 依赖。
 *
 * 注意：项目里的 ICONV 等价物只有 TextDecoder('gbk')，Safari 15 之前不支持，取不到就返回空数组，
 * 调用方要能接受空表（覆盖率显示为"—"，候选池退化成只有字形名 + ASCII）。
 */

/** GB2312 一二级汉字，level：1 一级（3755 字）/ 2 二级（3008 字）/ 其他 表示两级都要 */
export function gb2312Chars(level) {
  let dec;
  try { dec = new TextDecoder('gbk'); } catch (e) { return []; }
  const ranges = level === 1 ? [[0xB0, 0xD7]] : level === 2 ? [[0xD8, 0xF7]] : [[0xB0, 0xF7]];
  const out = [];
  const buf = new Uint8Array(2);
  for (const [from, to] of ranges) {
    for (let hi = from; hi <= to; hi++) {
      for (let lo = 0xA1; lo <= 0xFE; lo++) {
        buf[0] = hi; buf[1] = lo;
        const ch = dec.decode(buf);
        if (ch && ch !== '\uFFFD' && /[\u4E00-\u9FFF]/.test(ch)) out.push(ch);
      }
    }
  }
  return out;
}

/** GB2312 里的符号区（全角标点、制表符等），A1A1–A9FE */
export function gb2312Symbols() {
  let dec;
  try { dec = new TextDecoder('gbk'); } catch (e) { return []; }
  const out = [];
  const buf = new Uint8Array(2);
  for (let hi = 0xA1; hi <= 0xA9; hi++) {
    for (let lo = 0xA1; lo <= 0xFE; lo++) {
      buf[0] = hi; buf[1] = lo;
      const ch = dec.decode(buf);
      if (ch && ch !== '\uFFFD' && !/[\u4E00-\u9FFF\uE000-\uF8FF]/.test(ch)) out.push(ch);
    }
  }
  return [...new Set(out)];
}