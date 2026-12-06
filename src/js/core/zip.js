/**
 * 极小的 zip 打包器（浏览器端，无依赖）
 *
 * 为什么要自己写：图标字体拆 SVG 时一次要导几十上百个文件，挨个触发下载会被浏览器
 * 拦掉大半，用户还得去「已阻止的下载」里一个个放行。打成一个 zip 只下一次。
 *
 * 只实现最必要的部分：
 * - 单卷、无加密、无 zip64（超过 4GB 或 6 万个文件本来就该改方案）
 * - 有 CompressionStream 就 deflate（method 8），压缩后反而变大或浏览器不支持时退回 store（method 0）
 * - 文件名走 UTF-8（置通用标志位 bit 11），中文名不乱码
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== 'function') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (e) {
    return null;    // 有的浏览器认 'deflate-raw' 之外的写法，失败就退回 store
  }
}

/** 本地时间 → DOS 日期/时间（zip 的老格式，1980 起算，2 秒精度） */
function dosStamp(d) {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  };
}

class Writer {
  constructor(size) {
    this.buf = new Uint8Array(size);
    this.view = new DataView(this.buf.buffer);
    this.pos = 0;
  }
  u16(v) { this.view.setUint16(this.pos, v, true); this.pos += 2; return this; }
  u32(v) { this.view.setUint32(this.pos, v >>> 0, true); this.pos += 4; return this; }
  bytes(b) { this.buf.set(b, this.pos); this.pos += b.length; return this; }
}

/**
 * @param {{name: string, data: string|Uint8Array}[]} entries
 * @param {{onProgress?: (done: number, total: number) => void}} [opts]
 * @returns {Promise<Blob>}
 */
export async function makeZip(entries, opts = {}) {
  if (!entries.length) throw new Error('没有要打包的文件');
  if (entries.length > 60000) throw new Error('文件太多（超过 6 万个），打包器不处理，改用 sprite');

  const enc = new TextEncoder();
  const stamp = dosStamp(new Date());
  const chunks = [];
  const central = [];
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const name = enc.encode(entry.name);
    const raw = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const crc = crc32(raw);

    const packed = await deflateRaw(raw);
    const useDeflate = !!packed && packed.length < raw.length;
    const body = useDeflate ? packed : raw;
    const method = useDeflate ? 8 : 0;

    const local = new Writer(30 + name.length);
    local.u32(0x04034b50).u16(20).u16(0x0800).u16(method)
      .u16(stamp.time).u16(stamp.date)
      .u32(crc).u32(body.length).u32(raw.length)
      .u16(name.length).u16(0);
    local.bytes(name);

    chunks.push(local.buf, body);
    central.push({ name, crc, method, csize: body.length, usize: raw.length, offset });
    offset += local.buf.length + body.length;

    if (opts.onProgress) opts.onProgress(i + 1, entries.length);
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const f of central) {
    const rec = new Writer(46 + f.name.length);
    rec.u32(0x02014b50).u16(20).u16(20).u16(0x0800).u16(f.method)
      .u16(stamp.time).u16(stamp.date)
      .u32(f.crc).u32(f.csize).u32(f.usize)
      .u16(f.name.length).u16(0).u16(0)
      .u16(0).u16(0).u32(0).u32(f.offset);
    rec.bytes(f.name);
    chunks.push(rec.buf);
    cdSize += rec.buf.length;
  }

  const end = new Writer(22);
  end.u32(0x06054b50).u16(0).u16(0).u16(central.length).u16(central.length)
    .u32(cdSize).u32(cdStart).u16(0);
  chunks.push(end.buf);

  return new Blob(chunks, { type: 'application/zip' });
}