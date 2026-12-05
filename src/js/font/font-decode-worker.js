/**
 * 反混淆比对线程
 *
 * 主线程解析字体、渲染候选字符，把「候选格子」丢过来；这里只做字形栅格化与比对。
 * 放线程里的理由：8000 字形 × 7000 候选是上亿次浮点乘加，放主线程页面会僵死好几秒。
 *
 * 字形栅格化走 core/rasterize.js 的纯 JS 轮廓填充，不碰 canvas，
 * 所以这个 Worker 在任何支持 module worker 的浏览器里都能跑。
 * 比对逻辑在 core/font-decode-match.js，与主线程、Node 服务端共用同一份。
 */

import '../vendor/opentype.min.js';
import { matchAll } from './font-decode-match.js';
import { createOutlineRasterizer } from './rasterize.js';

const rasterize = createOutlineRasterizer();

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || msg.type !== 'match') return;
  try {
    const font = opentype.parse(msg.buffer);
    const cmap = (font.tables.cmap && font.tables.cmap.glyphIndexMap) || {};
    const cps = Object.keys(cmap).map(Number).sort((a, b) => a - b);
    const raw = msg.raw instanceof Uint8Array ? msg.raw : new Uint8Array(msg.raw);
    const t0 = Date.now();
    const results = await matchAll({
      font, cps, chars: msg.chars, raw, rasterize,
      onProgress: (done, total) => self.postMessage({ type: 'progress', done, total })
    });
    self.postMessage({ type: 'done', results, ms: Date.now() - t0, cand: msg.chars.length });
  } catch (err) {
    self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
};