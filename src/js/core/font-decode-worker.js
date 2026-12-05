/**
 * 反混淆比对线程
 *
 * 主线程解析字体、渲染候选字符，把「码点 + 候选格子」丢过来；这里只做轮廓栅格化与比对。
 * 放线程里的理由：8000 字形 × 7000 候选是上亿次浮点乘加，放主线程页面会僵死好几秒。
 *
 * 计算逻辑全在 core/font-decode-match.js，与主线程、Node 共用的同一份，这里只是壳。
 * 用 module worker 加载（new Worker(url, { type: 'module' })）。
 */

import '../vendor/opentype.min.js';
import { defaultCanvasFactory, matchAll } from './font-decode-match.js';

const makeCanvas = defaultCanvasFactory();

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
      font, cps, chars: msg.chars, raw, makeCanvas,
      onProgress: (done, total) => self.postMessage({ type: 'progress', done, total })
    });
    self.postMessage({ type: 'done', results, ms: Date.now() - t0, cand: msg.chars.length });
  } catch (err) {
    self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
};