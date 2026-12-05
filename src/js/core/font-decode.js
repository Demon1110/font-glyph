/**
 * 字体反混淆 SDK
 *
 * 网站做字体反爬时，会把页面里的字换成私有区码点或生僻字，再配一张自定义字体把它们画回原样，
 * 于是人眼看着正常、复制出来全是乱码。这个模块把那张字体反编译成「码点 → 真实字符」的字典，
 * 并顺手把乱码文本还原。
 *
 * 两条识别路径：
 *   字形名   —— 多数混淆字体只打乱 cmap，字形名（uniXXXX / AGL 标准名）仍是真实字符
 *   字形轮廓 —— 字形名被改掉、或整张表干脆没有名字（post 3.0，网页字体里很常见）时，
 *               把每个字形画出来，与候选字符的渲染结果比对
 *
 * 用法（浏览器 / Node 通用，Node 需自行注入 makeCanvas 与 renderChar）：
 *
 *   import { FontDecoder } from './font-decode.js';
 *
 *   const dec = await FontDecoder.load(woffBuffer);
 *   await dec.identify();                       // 建字典，默认 auto
 *   console.log(dec.dict());                    // { 27211: '和', ... }
 *   console.log(dec.decode('橛毥櫃'));           // { text: '和门重', ... }
 *   console.log(dec.json('uplus'));              // { "U+6A4B": "和", ... }
 *
 * 计算部分在 font-decode-match.js，本文件只负责解析、候选池、合并判定与文本还原。
 */

import { gb2312Chars } from './gb2312.js';
import { unwrapTtc } from './fontkit.js';
import {
  DIM, defaultCanvasFactory, gridFromCanvas, GRID, OUT, matchAll
} from './font-decode-match.js';
import { createOutlineRasterizer } from './rasterize.js';

export { matchAll, defaultCanvasFactory, GRID, OUT, DIM };

/* ---------- 字形名 → 字符 ---------- */

const AGL = {};
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz') AGL[c] = c;
'zero one two three four five six seven eight nine'.split(' ').forEach((n, i) => { AGL[n] = String(i); });
Object.assign(AGL, {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&',
  quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-',
  period: '.', slash: '/', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?',
  at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_',
  grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~'
});

export function isPlaceholderName(name) {
  return !name || /^glyph\d+$/i.test(name) || /^\.notdef$/.test(name);
}

/** 字形名 → 字符：uniXXXX / uXXXX 之外，再查 AGL（zero / bracketleft / h 这些） */
export function glyphNameToChar(name) {
  if (isPlaceholderName(name)) return null;
  if (/^uni([0-9A-Fa-f]{4})+$/.test(name)) {
    return name.slice(3).match(/.{4}/g).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  }
  if (/^u[0-9A-Fa-f]{4,6}$/.test(name)) {
    const cp = parseInt(name.slice(1), 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : null;
  }
  const base = name.split('.')[0];
  return AGL[base] || null;
}

export function codepointLabel(cp) {
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

/* ---------- 文本：实体 / 转义 / 码点列表 ---------- */

export function unescapeText(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * 整行都是码点时就当码点列表解析。
 * 带 U+ 前缀的自动认；不带前缀的必须显式开 hex，否则「2024」这种数字会被当成码点。
 */
export function expandCodepoints(s, has = () => true, { hex = false } = {}) {
  const toks = s.trim().split(/[\s,;，；]+/).filter(Boolean);
  if (!toks.length) return s;
  const allPrefixed = toks.every((t) => /^U\+[0-9A-Fa-f]{4,6}$/.test(t));
  const allHex = toks.every((t) => /^[0-9A-Fa-f]{4,6}$/.test(t));
  if (!allPrefixed && !(hex && allHex)) return s;
  const cps = toks.map((t) => parseInt(t.replace(/^U\+/i, ''), 16));
  if (cps.some((cp) => !Number.isFinite(cp) || cp > 0x10ffff)) return s;
  if (!cps.some((cp) => has(cp))) return s;
  return cps.map((cp) => String.fromCodePoint(cp)).join('');
}

/* ---------- 候选字符渲染（默认实现：浏览器 canvas + 系统字体） ---------- */

/**
 * 造一个「字符 → 32×32 灰度格子」的渲染器。
 * Node 侧不需要这个：直接给 identify 传自己的 renderChar。
 */
export function createCanvasRenderer({ family = 'sans-serif', makeCanvas = defaultCanvasFactory() } = {}) {
  let src = null;
  let tmp = null;
  return function renderChar(ch) {
    if (!src) {
      src = makeCanvas(GRID, GRID);
      tmp = makeCanvas(OUT, OUT);
    }
    const cx = src.ctx;
    cx.setTransform(1, 0, 0, 1, 0, 0);
    cx.clearRect(0, 0, GRID, GRID);
    cx.font = `${Math.round(GRID * 0.78)}px ${family}`;
    cx.textBaseline = 'alphabetic';
    cx.fillStyle = '#000';
    try { cx.fillText(ch, GRID * 0.1, GRID * 0.8); } catch (e) { return null; }
    return gridFromCanvas(src, tmp);
  };
}

/* ---------- 结果合并 ---------- */

/**
 * 把比对结果写回 entries。
 * 判定口径（调过好几轮，别再随手改）：
 *   轮廓可用 —— score ≥ 0.62
 *   存疑     —— margin < 0.04，与第二名几乎并列
 *   字形名可疑 —— 字形名那个字在轮廓前三里拿到的分数，比最佳低 0.08 以上，且最佳自己 ≥ 0.85
 *                （I / l 裁掉空白后几乎同形，差一点不算可疑）
 */
export function mergeResults(entries, results, { mode = 'auto', verify = true } = {}) {
  const byCp = new Map(results.map((r) => [r.cp, r]));
  for (const e of entries) {
    const r = byCp.get(e.cp);
    if (!r) {
      if (mode === 'outline') { e.char = null; e.method = ''; }
      continue;
    }
    e.matchChar = r.char;
    e.score = r.score;
    e.margin = r.margin;
    const usable = r.score >= 0.62;
    const shaky = r.margin < 0.04;

    if (mode === 'outline') {
      e.char = usable ? r.char : null;
      e.method = usable ? (shaky ? '轮廓?' : '轮廓') : '';
      continue;
    }
    if (e.nameChar) {
      const i = r.top ? r.top.indexOf(e.nameChar) : -1;
      const nameScore = i >= 0 ? r.scores[i] : -1;
      const conflict = r.char !== e.nameChar && r.score >= 0.85 && r.score - nameScore >= 0.08;
      e.char = e.nameChar;
      e.method = conflict ? '字形名?' : '字形名';
    } else if (usable) {
      e.char = r.char;
      e.method = shaky ? '轮廓?' : '轮廓';
    } else {
      e.char = null;
      e.method = '';
    }
  }
  return entries;
}

/* ---------- 字典格式化 ---------- */

export const DICT_FORMATS = ['uplus', 'hex', 'dec', 'reverse'];

export function formatDictionary(entries, format = 'uplus') {
  const es = entries.filter((e) => e.char);
  const o = {};
  if (format === 'reverse') {
    for (const e of es) o[e.char] = '0x' + e.cp.toString(16).toLowerCase();
    return o;
  }
  for (const e of es) {
    const key = format === 'hex' ? '0x' + e.cp.toString(16).toLowerCase()
      : format === 'dec' ? String(e.cp)
        : codepointLabel(e.cp);
    o[key] = e.char;
  }
  return o;
}

/* ---------- 主体 ---------- */

export class FontDecoder {
  /**
   * @param {ArrayBuffer|Uint8Array|Blob|File} input 字体文件
   * @param {object} [opts]
   * @param {string} [opts.label]       显示名，默认「未命名字体」
   * @param {number} [opts.ttcFace]     TTC 取第几个字面，默认 0
   * @param {Function} [opts.makeCanvas] 画布工厂，Node 侧必须给
   * @param {string} [opts.refFamily]   参考字体族（轮廓比对时渲染候选字符用）
   */
  static async load(input, opts = {}) {
    const buffer = await toArrayBuffer(input);
    const ttc = unwrapTtc(buffer, opts.label || '');
    const buf = ttc ? ttc.buffer : buffer;
    const tag = headTag(buf);
    if (tag === 'wOF2') throw new Error('WOFF2 需要 brotli 解压，请先另存为 ttf / otf / woff');
    const ot = globalThis.opentype;
    if (!ot) throw new Error('缺少 opentype.js，请先引入 src/js/vendor/opentype.min.js');
    const font = ot.parse(buf);
    const cmap = font.tables.cmap && font.tables.cmap.glyphIndexMap;
    if (!cmap || !Object.keys(cmap).length) throw new Error('这个字体没有字符映射表（cmap 为空）');
    return new FontDecoder(font, buf, { ...opts, ttc });
  }

  constructor(font, buffer, opts = {}) {
    this.font = font;
    this.buffer = buffer;
    this.label = opts.label || '未命名字体';
    this.ttc = opts.ttc || null;
    this.refFamily = opts.refFamily || '';
    this.makeCanvas = opts.makeCanvas || null;
    this.entries = [];
    this._map = new Map();
    this._nameMode = null;
  }

  /** 内容哈希，做缓存 key 用（同一份字体挂在不同 URL 下也能复用字典） */
  async hash() {
    const buf = this.buffer;
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (subtle && subtle.digest) {
      try {
        const d = await subtle.digest('SHA-256', buf.slice(0));
        return [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
      } catch (e) { /* 非安全上下文退回抽样哈希 */ }
    }
    const u8 = new Uint8Array(buf);
    let h = 0x811c9dc5;
    for (let i = 0; i < u8.length; i += 7) {
      h ^= u8[i];
      h = (h * 0x01000193) >>> 0;
    }
    return `f${h.toString(16)}-${u8.length}`;
  }

  get cmap() {
    return (this.font.tables.cmap && this.font.tables.cmap.glyphIndexMap) || {};
  }

  get codepoints() {
    return Object.keys(this.cmap).map(Number).sort((a, b) => a - b);
  }

  /** 解析 cmap 与字形名，生成 entries（此时还没有轮廓结果） */
  buildEntries() {
    const cmap = this.cmap;
    this.entries = Object.keys(cmap).map((k) => {
      const gid = cmap[k];
      const glyph = this.font.glyphs.get(gid);
      const name = glyph ? glyph.name : '';
      return {
        cp: Number(k), gid, name,
        code: codepointLabel(Number(k)),
        nameChar: glyphNameToChar(name),
        matchChar: null, score: null, margin: null, char: null, method: ''
      };
    }).sort((a, b) => a.cp - b.cp);
    this._nameMode = null;
    return this.entries;
  }

  get namedCount() {
    return this.entries.filter((e) => e.nameChar).length;
  }

  /** 先按字形名落一版；outline 模式下清空，等轮廓结果 */
  applyNames(mode = 'auto') {
    if (!this.entries.length) this.buildEntries();
    for (const e of this.entries) {
      if (mode !== 'outline' && e.nameChar) {
        e.char = e.nameChar;
        e.method = '字形名';
      } else {
        e.char = null;
        e.method = '';
      }
    }
    this._nameMode = mode;
    this._rebuildMap();
    return this;
  }

  _rebuildMap() {
    this._map = new Map();
    for (const e of this.entries) if (e.char) this._map.set(e.cp, e);
  }

  /** 手工改过 entries 的 char 之后调它，让查表用的 map 跟上 */
  rebuildMap() {
    this._rebuildMap();
    return this;
  }

  /** 候选池：字形名解析出的字符 + ASCII + GB2312 一二级 + 用户补充 */
  candidatePool({ extra = '', gb = 12, ascii = true } = {}) {
    const set = new Set();
    for (const e of this.entries) if (e.nameChar) set.add(e.nameChar);
    if (ascii) for (let c = 0x20; c <= 0x7e; c++) set.add(String.fromCharCode(c));
    if (gb !== false && gb !== 0) for (const ch of gb2312Chars(gb)) set.add(ch);
    for (const ch of Array.from(extra || '')) if (ch.trim()) set.add(ch);
    return [...set];
  }

  /**
   * 渲染候选字符的灰度格子。
   * @param {string[]} chars
   * @param {object}   [opts]
   * @param {Function} [opts.renderChar] 字符 → Uint8Array(1024) | null
   * @param {object}   [opts.cache]      形如 {sig, raw, keepChars} 的对象，跨次复用
   */
  async renderPool(chars, opts = {}) {
    const family = opts.family || this.refFamily || 'sans-serif';
    // 画布只在真的要自己渲染候选时才碰，Node 里传了 renderChar 就不会走到 defaultCanvasFactory
    let render = opts.renderChar;
    if (!render) {
      const makeCanvas = opts.makeCanvas || this.makeCanvas || defaultCanvasFactory();
      render = createCanvasRenderer({ family, makeCanvas });
    }
    const sig = `${family}|${chars.length}`;
    if (opts.cache && opts.cache.sig === sig) {
      return { raw: opts.cache.raw, keepChars: opts.cache.keepChars, cached: true };
    }

    const stride = DIM;
    const yieldFn = opts.onYield || (() => new Promise((r) => setTimeout(r, 0)));
    let raw = new Uint8Array(chars.length * stride);
    const keepChars = [];
    for (let i = 0; i < chars.length; i++) {
      if (opts.isAborted && opts.isAborted()) break;
      const grid = render(chars[i]);
      if (grid) {
        raw.set(grid, keepChars.length * stride);
        keepChars.push(chars[i]);
      }
      if (opts.onProgress && ((i & 255) === 255 || i === chars.length - 1)) {
        opts.onProgress(i + 1, chars.length);
      }
      // 每 512 个让出一次事件循环，主线程渲染时才不会把页面顶死
      if ((i & 511) === 511) await yieldFn();
    }
    raw = raw.slice(0, keepChars.length * stride);
    if (opts.cache) {
      opts.cache.sig = sig;
      opts.cache.raw = raw;
      opts.cache.keepChars = keepChars;
    }
    return { raw, keepChars, cached: false };
  }

  /**
   * 建字典。
   *
   * @param {object} [opts]
   * @param {'auto'|'name'|'outline'} [opts.mode='auto']
   * @param {boolean} [opts.verify=true]    用轮廓校验字形名
   * @param {string}  [opts.extraCandidates='']
   * @param {string}  [opts.refFamily]
   * @param {Function}[opts.renderChar]      字符 → 灰度格子（Node 侧必给）
   * @param {Function}[opts.makeCanvas]
   * @param {object}  [opts.poolCache]       候选格子缓存
   * @param {Worker}  [opts.worker]          给了就在线程里比对
   * @param {Function}[opts.onProgress]      ({phase, done, total, ms}) => void
   * @param {Function}[opts.isAborted]
   */
  async identify(opts = {}) {
    const mode = opts.mode || 'auto';
    const verify = opts.verify !== false;
    const onProgress = opts.onProgress || null;
    const isAborted = opts.isAborted || null;

    if (!this.entries.length || this._nameMode !== mode) this.applyNames(mode);
    else this._rebuildMap();

    const needOutline = mode === 'outline'
      || (mode === 'auto' && this.entries.some((x) => !x.nameChar))
      || verify;
    if (!needOutline) {
      return { mode, results: [], outline: false, cand: 0, ms: 0 };
    }

    const chars = opts.chars || this.candidatePool({ extra: opts.extraCandidates });
    if (!chars.length) return { mode, results: [], outline: true, cand: 0, ms: 0, note: 'empty-pool' };

    const { raw, keepChars } = await this.renderPool(chars, {
      family: opts.refFamily || this.refFamily,
      renderChar: opts.renderChar,
      makeCanvas: opts.makeCanvas,
      cache: opts.poolCache,
      isAborted,
      onProgress: (done, total) => onProgress && onProgress({ phase: 'render', done, total }),
      onYield: opts.onYield
    });
    if (!keepChars.length) return { mode, results: [], outline: true, cand: 0, note: 'empty-pool' };

    let results = [];
    let ms = 0;
    if (opts.worker) {
      // 两份都要拷贝：字体 buffer 与候选格子都归 Worker 所有（转移后主线程这边就用不了了）
      const out = await runInWorker(opts.worker, {
        buffer: this.buffer.slice(0),
        chars: keepChars,
        raw: raw.slice().buffer
      }, { onProgress, isAborted });
      results = out.results;
      ms = out.ms;
    } else {
      const t0 = Date.now();
      const engine = opts.engine || 'outline';
      results = await matchAll({
        font: this.font,
        cps: this.codepoints,
        chars: keepChars,
        raw,
        // outline：纯 JS 轮廓填充，浏览器 / Worker / Node 都不用 canvas
        // canvas：老路子，字形先画到 canvas 再取像素
        rasterize: engine === 'canvas' ? null : createOutlineRasterizer(),
        makeCanvas: engine === 'canvas'
          ? (opts.makeCanvas || this.makeCanvas || defaultCanvasFactory())
          : null,
        onProgress: (done, total) => onProgress && onProgress({ phase: 'match', done, total }),
        onYield: opts.onYield || (() => new Promise((r) => setTimeout(r, 0))),
        isAborted
      });
      ms = Date.now() - t0;
    }

    mergeResults(this.entries, results, { mode, verify });
    this._rebuildMap();
    return { mode, results, outline: true, cand: keepChars.length, ms };
  }

  /** 把一批比对结果并进 entries（缓存命中时用，省掉重算） */
  applyResults(results, { mode = 'auto', verify = true } = {}) {
    mergeResults(this.entries, results, { mode, verify });
    this._rebuildMap();
    return this;
  }

  /** 码点 → 字符，只含已识别的 */
  dict() {
    const o = {};
    for (const e of this.entries) if (e.char) o[e.cp] = e.char;
    return o;
  }

  get map() {
    return this._map;
  }

  /**
   * 还原一段文字。字典里没有的字符原样保留，并单独列出来。
   * @returns {{text:string, source:string, hit:number, total:number, unmapped:Array<{cp:number,ch:string,count:number}>}}
   *          source 是解完实体与转义、准备查表的那串字符（页面拿它画「原始字形」预览）
   */
  decode(text, opts = {}) {
    let s = String(text == null ? '' : text);
    if (opts.unescape !== false) s = unescapeText(s);
    s = expandCodepoints(s, (cp) => this._map.has(cp), { hex: opts.hex === true });

    const unmapped = new Map();
    let hit = 0;
    let out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      const e = this._map.get(cp);
      if (e) { out += e.char; hit++; } else {
        out += ch;
        if (cp > 0x7f && cp !== 0xfffd) unmapped.set(cp, (unmapped.get(cp) || 0) + 1);
      }
    }
    return {
      text: out,
      source: s,
      hit,
      total: [...s].length,
      unmapped: [...unmapped.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([cp, count]) => ({ cp, ch: String.fromCodePoint(cp), count }))
    };
  }

  /** 字典 JSON 文本；format：uplus | hex | dec | reverse */
  json(format = 'uplus', { space = 2 } = {}) {
    return JSON.stringify(formatDictionary(this.entries, format), null, space);
  }

  stats() {
    const es = this.entries;
    const done = es.filter((e) => e.char).length;
    const warn = es.filter((e) => e.method === '字形名?' || e.method === '轮廓?').length;
    return {
      total: es.length,
      done,
      miss: es.length - done,
      warn,
      byMethod: {
        name: es.filter((e) => e.method === '字形名').length,
        outline: es.filter((e) => e.method === '轮廓').length
      }
    };
  }
}

/* ---------- 杂项 ---------- */

async function toArrayBuffer(input) {
  if (!input) throw new Error('没有拿到字体文件');
  if (input instanceof ArrayBuffer) return input;
  if (ArrayBuffer.isView(input)) return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  if (typeof input.arrayBuffer === 'function') return input.arrayBuffer();
  throw new Error('字体文件类型不支持，需要 ArrayBuffer / Uint8Array / Blob / File');
}

function headTag(buf) {
  const t = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  return String.fromCharCode(t[0], t[1], t[2], t[3]);
}

/** 把比对甩给 Worker，协议见 core/font-decode-worker.js */
function runInWorker(worker, payload, { onProgress, isAborted } = {}) {
  return new Promise((resolve, reject) => {
    const onMessage = (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'progress') {
        if (onProgress) onProgress({ phase: 'match', done: msg.done, total: msg.total });
        if (isAborted && isAborted()) { cleanup(); resolve({ results: [], ms: 0, aborted: true }); }
        return;
      }
      if (msg.type === 'error') { cleanup(); reject(new Error(msg.message)); return; }
      if (msg.type === 'done') { cleanup(); resolve({ results: msg.results || [], ms: msg.ms || 0 }); }
    };
    const onError = (e) => { cleanup(); reject(new Error(e.message || '比对线程出错')); };
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    try {
      worker.postMessage(
        { type: 'match', buffer: payload.buffer, chars: payload.chars, raw: payload.raw },
        [payload.buffer, payload.raw]
      );
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}