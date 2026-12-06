/**
 * sfnt（ttf / otf）→ WOFF 1.0，纯二进制，不碰 DOM，浏览器 / Worker / Node 通用。
 *
 * WOFF 1.0 = 44 字节头 + 20 字节 × 表数 的目录 + 每张表单独 zlib 压缩的数据区。
 * 压缩用 CompressionStream('deflate')：它产出的是 RFC 1950 的 zlib 流，正好是 WOFF
 * 要的那一种，浏览器、opentype.js、fontTools 都直接认，不用自带 deflate 实现。
 *
 * 规范里两条容易漏：
 *   1. 目录必须按 tag 升序。重排表序后 head.checkSumAdjustment 依赖的新布局变了，
 *      必须按新布局重算，否则严格校验的软件（Windows 字体安装、FontTools）会判坏；
 *   2. 压缩后不比原来小就存原样，此时 compLength === origLength，读端靠这个判断「没压缩」。
 *
 * WOFF2 不在这里：它用 brotli + 另一套表变换，浏览器没有现成的 brotli 编码器。
 */

const WOFF_SIGNATURE = 0x774f4646;   // 'wOFF'
const CHECKSUM_MAGIC = 0xb1b0afba;

/** 认得的 sfnt 版本号 → 给人看的格式名 */
const FLAVORS = new Map([
  [0x00010000, 'TrueType'],
  [0x74727565, 'TrueType（Apple true）'],
  [0x4f54544f, 'CFF（OTF）'],
]);

const align4 = (n) => (n + 3) & ~3;

const tagAt = (bytes, o) =>
  String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);

/**
 * 大端 uint32 累加，末尾不足 4 字节按 0 补——字体校验和就这么算。
 * @param {Uint8Array} bytes
 * @param {number} start
 * @param {number} len
 */
function checksum32(bytes, start, len) {
  let sum = 0;
  const end = start + len;
  for (let p = start; p < end; p += 4) {
    const b0 = bytes[p] || 0, b1 = bytes[p + 1] || 0, b2 = bytes[p + 2] || 0, b3 = bytes[p + 3] || 0;
    sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
  }
  return sum;
}

/**
 * 读 sfnt 的偏移表与表目录。只做结构校验，不解释任何一张表的内容。
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {{bytes:Uint8Array, flavor:number, kind:string, numTables:number,
 *            tables:Array<{tag:string, tagCode:number, checksum:number, off:number, len:number}>}}
 */
export function readSfnt(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 12) throw new Error('文件不足 12 字节，不是字体文件');

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = tagAt(bytes, 0);
  if (sig === 'ttcf') throw new Error('这是字体集合（.ttc），要先拆成单个 ttf / otf');
  if (sig === 'wOFF') throw new Error('这已经是 WOFF 文件了，不用再转');
  if (sig === 'wOF2') throw new Error('WOFF2 要用 brotli，本页不处理，请先转回 ttf / otf');

  const flavor = dv.getUint32(0);
  const kind = FLAVORS.get(flavor);
  if (!kind) throw new Error(`不认识的字头「${sig.replace(/[^\x20-\x7e]/g, '·')}」，可能不是字体文件`);

  const numTables = dv.getUint16(4);
  if (!numTables) throw new Error('表目录是空的，字体可能已损坏');
  if (12 + numTables * 16 > bytes.byteLength) throw new Error('表目录被截断，文件可能不完整');

  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const o = 12 + i * 16;
    const tagCode = dv.getUint32(o);
    const off = dv.getUint32(o + 8);
    const len = dv.getUint32(o + 12);
    if (off + len > bytes.byteLength) {
      throw new Error(`表 ${tagAt(bytes, o)} 超出文件范围，文件可能不完整`);
    }
    tables.push({ tag: tagAt(bytes, o), tagCode, checksum: dv.getUint32(o + 4), off, len });
  }

  return { bytes, flavor, kind, numTables, tables };
}

/**
 * 按 tag 升序把表重排成一份新的 sfnt，顺便重算 head.checkSumAdjustment。
 * 这张「重建后的 sfnt」有两处用处：算出 totalSfntSize，以及作为压缩的数据来源——
 * WOFF 读端重建时就是按目录顺序拼的，用它做基准校验和才对得上。
 */
function rebuildSfnt(parsed) {
  const tables = parsed.tables.slice().sort((a, b) => a.tagCode - b.tagCode);
  const n = tables.length;

  let size = 12 + n * 16;
  for (const t of tables) size += align4(t.len);

  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);

  ov.setUint32(0, parsed.flavor);
  ov.setUint16(4, n);
  const pow = 2 ** Math.floor(Math.log2(n));
  ov.setUint16(6, pow * 16);                  // searchRange
  ov.setUint16(8, Math.log2(pow));            // entrySelector
  ov.setUint16(10, n * 16 - pow * 16);        // rangeShift

  let pos = 12 + n * 16;
  tables.forEach((t, i) => {
    const o = 12 + i * 16;
    ov.setUint32(o, t.tagCode);
    ov.setUint32(o + 8, pos);
    ov.setUint32(o + 12, t.len);
    out.set(parsed.bytes.subarray(t.off, t.off + t.len), pos);
    t.newOff = pos;
    pos += align4(t.len);
  });

  const headIndex = tables.findIndex((t) => t.tag === 'head');
  const headOffset = headIndex >= 0 ? tables[headIndex].newOff : -1;

  // checkSumAdjustment 依赖整份文件的字节，先清零再逐表求校验和，最后一次性补上
  if (headOffset >= 0) ov.setUint32(headOffset + 8, 0);
  tables.forEach((t, i) => {
    t.checksum = checksum32(out, t.newOff, t.len);
    ov.setUint32(12 + i * 16 + 4, t.checksum);
  });
  if (headOffset >= 0) {
    const sum = checksum32(out, 0, size);
    ov.setUint32(headOffset + 8, (CHECKSUM_MAGIC - sum) >>> 0);
  }

  return { bytes: out, tables, headIndex };
}

/** zlib 压缩（RFC 1950），WOFF 数据区要的就是这一种 */
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 转 WOFF 1.0。
 *
 * @param {ArrayBuffer|Uint8Array} input 已经是单个 sfnt（ttc 请先用 fontkit 的 unwrapTtc 拆面）
 * @param {object} [opts]
 * @param {(done:number, total:number, tag:string)=>void} [opts.onProgress]
 * @returns {Promise<{bytes:Uint8Array, kind:string, numTables:number, major:number, minor:number,
 *   origSize:number, woffSize:number, totalSfntSize:number,
 *   tables:Array<{tag:string, orig:number, comp:number}>}>} tables 按省下的字节从多到少排
 */
export async function toWoff(input, { onProgress } = {}) {
  const parsed = readSfnt(input);
  const { bytes: sfnt, tables, headIndex } = rebuildSfnt(parsed);
  const n = tables.length;

  // WOFF 头里的 major/minor 取 head.fontRevision（16.16 定点数），没有 head 就写 1.0。
  // 小数部分按百分位取（6.2 → major 6 / minor 20），不然会写成 6.13107 这种没法看的值
  let major = 1, minor = 0;
  if (headIndex >= 0) {
    const dv = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
    const rev = dv.getUint32(tables[headIndex].newOff + 4);
    major = rev >>> 16;
    minor = Math.min(0xffff, Math.round(((rev & 0xffff) / 0x10000) * 100));
  }

  const comps = [];
  for (let i = 0; i < n; i++) {
    const t = tables[i];
    const raw = sfnt.subarray(t.newOff, t.newOff + t.len);
    let data = await deflate(raw);
    if (data.byteLength >= t.len) data = raw;      // 压不动就存原样
    comps.push(data);
    if (onProgress) onProgress(i + 1, n, t.tag);
  }

  const DIR = 20 * n;
  let total = 44 + DIR;
  for (const c of comps) total += align4(c.byteLength);

  const out = new Uint8Array(total);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, WOFF_SIGNATURE);
  ov.setUint32(4, parsed.flavor);
  ov.setUint32(8, total);                    // length，写错会被读端拒
  ov.setUint16(12, n);
  ov.setUint16(14, 0);                       // reserved
  ov.setUint32(16, sfnt.byteLength);         // totalSfntSize
  ov.setUint16(20, major);
  ov.setUint16(22, minor);
  // metaOffset / metaLength / metaOrigLength / privOffset / privLength 留 0（不带元数据与私有块）

  let pos = 44 + DIR;
  const stats = [];
  tables.forEach((t, i) => {
    const o = 44 + i * 20;
    ov.setUint32(o, t.tagCode);
    ov.setUint32(o + 4, pos);
    ov.setUint32(o + 8, comps[i].byteLength);
    ov.setUint32(o + 12, t.len);
    ov.setUint32(o + 16, t.checksum);
    out.set(comps[i], pos);
    pos += align4(comps[i].byteLength);
    stats.push({ tag: t.tag, orig: t.len, comp: comps[i].byteLength });
  });

  return {
    bytes: out,
    kind: parsed.kind,
    numTables: n,
    major,
    minor,
    origSize: parsed.bytes.byteLength,
    woffSize: total,
    totalSfntSize: sfnt.byteLength,
    tables: stats.sort((a, b) => (b.orig - b.comp) - (a.orig - a.comp)),
  };
}