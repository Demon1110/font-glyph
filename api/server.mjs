/**
 * 字体反混淆 HTTP 服务
 *
 * 把网页里那套识别逻辑原样搬到服务端：传一张混淆字体（可选再传一段乱码文字），
 * 直接返回「码点 → 真实字符」的字典，或者还原后的明文。
 *
 * 识别不依赖浏览器：字形栅格化走 core/rasterize.js 的纯 JS 轮廓填充，参考字形来自
 * api/ref/sans-sc.ttf（scripts/make_ref_font.py 生成的常用字子集），所以同一份字体在
 * 任何机器上出的字典都逐条一致。
 *
 * 启动：
 *   node api/server.mjs                 # 默认 0.0.0.0:8787
 *   PORT=9000 node api/server.mjs
 *
 * 接口：
 *   GET  /v1/health
 *   POST /v1/dict     字体二进制（octet-stream），或 multipart 的 font 字段
 *   POST /v1/decode   multipart：font 字段 + text 字段；也支持 octet-stream + ?text=
 *
 * 公共参数（query 或表单字段都行）：
 *   mode=auto|name|outline   verify=1|0   format=uplus|hex|dec|reverse
 *   extra=补充候选字        text=要还原的文字
 */

import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REF_FONT = path.join(HERE, 'ref', 'sans-sc.ttf');

// opentype.js 是 UMD 包，只在没有 exports/module 时把自己挂到 self 上。
// 服务端按 ESM 加载 .js，先补一个 self 指向 globalThis，它就能正常挂上来。
globalThis.self = globalThis;
await import(pathToFileURL(path.join(ROOT, 'src/js/vendor/opentype.min.js')).href);

const { FontDecoder } = await import(pathToFileURL(path.join(ROOT, 'src/js/font/font-decode.js')).href);
const { rasterizeGlyph } = await import(pathToFileURL(path.join(ROOT, 'src/js/font/rasterize.js')).href);

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_FONT = 8 * 1024 * 1024;      // 单张字体上限
const MAX_BODY = MAX_FONT + 1024 * 1024;
const CACHE_TTL = 24 * 3600 * 1000;    // 字典缓存一天（反爬方一般每天换字体）
const CACHE_MAX = 200;

/* ---------- 参考字体 ---------- */

let refFont = null;
let refRenderer = null;
let refError = '';

async function loadRefFont() {
  try {
    const buf = await readFile(REF_FONT);
    refFont = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const cmap = (refFont.tables.cmap && refFont.tables.cmap.glyphIndexMap) || {};
    const upm = refFont.unitsPerEm || 1000;
    const cache = new Map();
    refRenderer = (ch) => {
      const cp = ch.codePointAt(0);
      if (cache.has(cp)) return cache.get(cp);
      const gid = cmap[cp];
      const grid = gid == null ? null : rasterizeGlyph(refFont.glyphs.get(gid), upm);
      cache.set(cp, grid);
      return grid;
    };
  } catch (err) {
    refError = err.code === 'ENOENT'
      ? `缺少参考字体 ${path.relative(ROOT, REF_FONT)}，先跑 python scripts/make_ref_font.py`
      : String(err.message || err);
    console.error('[api] 参考字体加载失败：', refError);
  }
}

/* ---------- 字典缓存 ---------- */

const cache = new Map();      // key -> { results, at }
const inflight = new Map();   // key -> Promise

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL) { cache.delete(key); return null; }
  return hit;
}

function cacheSet(key, results) {
  cache.set(key, { results, at: Date.now() });
  if (cache.size > CACHE_MAX) {
    // 删最早的一半，比逐条看时间便宜
    const keys = [...cache.keys()].slice(0, Math.floor(CACHE_MAX / 2));
    for (const k of keys) cache.delete(k);
  }
}

/* ---------- 主体 ---------- */

async function analyze(fontBuf, opts) {
  const mode = opts.mode || 'auto';
  const verify = opts.verify !== '0' && opts.verify !== 'false';
  const extra = opts.extra || '';
  if (!refRenderer) throw httpError(503, 'ref_font_missing', refError || '参考字体未就绪');

  const dec = await FontDecoder.load(fontBuf, { label: opts.filename || 'upload.woff' });
  const hash = await dec.hash();
  const key = `${hash}|${mode}|${verify ? 1 : 0}|${extra}`;

  let usedCache = false;
  let results;

  const cached = cacheGet(key);
  const pending = inflight.get(key);
  if (cached || pending) {
    results = cached ? cached.results : await pending;
    usedCache = true;
    // 缓存里存的是 identify 的原始结果，重放一遍就能得到完全相同的字典
    dec.applyNames(mode);
    dec.applyResults(results, { mode, verify });
  } else {
    const job = (async () => {
      const out = await dec.identify({
        mode,
        verify,
        extraCandidates: extra,
        renderChar: refRenderer,
        onYield: null
      });
      return out.results || [];
    })();
    inflight.set(key, job);
    try {
      results = await job;
      cacheSet(key, results);
    } finally {
      inflight.delete(key);
    }
  }

  const dict = JSON.parse(dec.json(opts.format || 'uplus'));
  const out = {
    ok: true,
    fontHash: hash,
    label: dec.label,
    codepoints: dec.codepoints.length,
    dict,
    stats: dec.stats(),
    cached: usedCache
  };

  if (opts.text != null && opts.text !== '') {
    const r = dec.decode(opts.text, { unescape: opts.unescape !== '0', hex: opts.hex === '1' });
    out.text = r.text;
    out.source = r.source;
    out.hit = r.hit;
    out.total = r.total;
    out.unmapped = r.unmapped;
  }
  return out;
}

function httpError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

/* ---------- multipart ---------- */

function pickParam(head, key) {
  const m = new RegExp(`${key}=(?:"([^"]*)"|([^;\\r\\n]*))`, 'i').exec(head);
  return m ? (m[1] != null && m[1] !== '' ? m[1] : (m[2] || '')) : '';
}

function parseMultipart(buf, boundary) {
  const delim = Buffer.from(`--${boundary}`);
  const sep = Buffer.from('\r\n\r\n');
  const fields = {};
  let pos = buf.indexOf(delim);
  while (pos >= 0) {
    let start = pos + delim.length;
    if (buf[start] === 0x2d && buf[start + 1] === 0x2d) break;   // 收尾的 --
    if (buf[start] === 0x0d && buf[start + 1] === 0x0a) start += 2;
    const next = buf.indexOf(delim, start);
    if (next < 0) break;
    let end = next;
    if (buf[end - 2] === 0x0d && buf[end - 1] === 0x0a) end -= 2;
    const part = buf.subarray(start, end);
    const h = part.indexOf(sep);
    if (h > 0) {
      const head = part.subarray(0, h).toString('utf8');
      const data = part.subarray(h + 4);
      // name 可能带引号也可能不带（不同客户端差别很大，PowerShell 的 -Form 就不带）
      const name = pickParam(head, 'name');
      const filename = pickParam(head, 'filename') || '';
      if (name) fields[name] = { filename, data };
    }
    pos = next;
  }
  return fields;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(httpError(413, 'too_large', `请求体超过 ${(limit / 1024 / 1024).toFixed(0)} MB`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ---------- 路由 ---------- */

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  cors(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

const HELP = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>字体反混淆 API</title>
<style>body{font:15px/1.7 -apple-system,"Microsoft YaHei",sans-serif;max-width:760px;margin:48px auto;padding:0 20px;color:#222}
code,pre{background:#f4f5f8;border-radius:6px}code{padding:1px 5px}pre{padding:14px;overflow:auto;font-size:13px}
h1{font-size:22px}h2{font-size:16px;margin-top:28px}</style></head><body>
<h1>字体反混淆 API</h1>
<p>传一张用于字体反爬的混淆字体，返回「码点 → 真实字符」的字典；再传一段乱码文字，直接把明文还回来。</p>
<h2>健康检查</h2><pre>GET /v1/health</pre>
<h2>只要字典</h2><pre>curl -X POST --data-binary @font.woff \\
  "http://127.0.0.1:${PORT}/v1/dict"</pre>
<h2>传字体 + 乱码文字，直接还原</h2><pre>curl -F "font=@font.woff" \\
  -F "text=橛毥櫃" \\
  "http://127.0.0.1:${PORT}/v1/decode"</pre>
<h2>参数</h2>
<p><code>mode</code> auto / name / outline · <code>verify</code> 0 关掉轮廓校验 ·
<code>format</code> uplus / hex / dec / reverse · <code>extra</code> 补充候选字 ·
<code>text</code> 要还原的文字（/v1/dict 上也能带）</p>
</body></html>`;

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const route = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') {
    cors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && route === '/') {
    cors(res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HELP);
    return;
  }

  if (req.method === 'GET' && route === '/v1/health') {
    sendJson(res, 200, {
      ok: !!refRenderer,
      refFont: refRenderer ? path.relative(ROOT, REF_FONT) : null,
      error: refRenderer ? undefined : refError,
      cacheSize: cache.size,
      node: process.version
    });
    return;
  }

  if (req.method !== 'POST' || (route !== '/v1/dict' && route !== '/v1/decode')) {
    sendJson(res, 404, { ok: false, error: { code: 'not_found', message: '没有这个接口' } });
    return;
  }

  const body = await readBody(req, MAX_BODY);
  const ctype = String(req.headers['content-type'] || '');
  const opts = {
    mode: url.searchParams.get('mode') || undefined,
    verify: url.searchParams.get('verify') || undefined,
    format: url.searchParams.get('format') || undefined,
    extra: url.searchParams.get('extra') || undefined,
    text: url.searchParams.get('text') || undefined,
    unescape: url.searchParams.get('unescape') || undefined,
    hex: url.searchParams.get('hex') || undefined
  };

  let fontBuf = null;
  if (ctype.startsWith('multipart/form-data')) {
    const m = ctype.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    const boundary = m ? (m[1] || m[2]) : '';
    if (!boundary) throw httpError(400, 'bad_request', 'multipart 少了 boundary');
    const fields = parseMultipart(body, boundary);
    if (fields.font && fields.font.data.length) {
      fontBuf = toArrayBuffer(fields.font.data);
      opts.filename = fields.font.filename;
    }
    for (const k of ['text', 'mode', 'verify', 'format', 'extra', 'unescape', 'hex']) {
      if (fields[k] && fields[k].data.length) opts[k] = fields[k].data.toString('utf8');
    }
  } else if (ctype.includes('application/json')) {
    let payload;
    try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch (e) {
      throw httpError(400, 'bad_request', 'JSON 解析失败');
    }
    if (payload.font) {
      const b64 = String(payload.font).replace(/^data:[^,]*,/, '');
      fontBuf = toArrayBuffer(Buffer.from(b64, 'base64'));
    }
    for (const k of ['text', 'mode', 'verify', 'format', 'extra', 'unescape', 'hex']) {
      if (payload[k] != null) opts[k] = String(payload[k]);
    }
  } else {
    fontBuf = toArrayBuffer(body);
  }

  if (!fontBuf || !fontBuf.byteLength) throw httpError(400, 'no_font', '没有收到字体文件');
  if (fontBuf.byteLength > MAX_FONT) throw httpError(413, 'too_large', '字体超过 8 MB');

  const head = Buffer.from(fontBuf, 0, Math.min(4, fontBuf.byteLength)).toString('latin1');
  if (head === 'wOF2') throw httpError(415, 'woff2_unsupported', 'WOFF2 需要 brotli 解压，请先转成 ttf / otf / woff');

  const t0 = Date.now();
  let out;
  try {
    out = await analyze(fontBuf, opts);
  } catch (err) {
    if (err.status) throw err;
    throw httpError(422, 'font_unreadable', `字体解析失败：${err.message || err}`);
  }
  out.ms = Date.now() - t0;
  if (!opts.text) delete out.source;
  sendJson(res, 200, out);
}

function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

/* ---------- 启动 ---------- */

const server = http.createServer((req, res) => {
  const t0 = Date.now();
  Promise.resolve()
    .then(() => handle(req, res))
    .catch((err) => {
      const status = err.status || 500;
      if (!res.headersSent) {
        sendJson(res, status, {
          ok: false,
          error: { code: err.code || 'internal', message: err.message || String(err) }
        });
      } else {
        res.end();
      }
      if (status >= 500) console.error('[api]', err);
    })
    .finally(() => {
      const ms = Date.now() - t0;
      console.log(`${new Date().toISOString()} ${req.method} ${req.url} ${res.statusCode} ${ms}ms`);
    });
});

server.setTimeout(60000);
server.requestTimeout = 60000;

await loadRefFont();
server.listen(PORT, HOST, () => {
  console.log(`[api] 字体反混淆服务 http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(`[api] 参考字体：${refRenderer ? path.relative(ROOT, REF_FONT) : `不可用（${refError}）`}`);
});