/**
 * 字体文件里的二进制读取：TTC 拆面、name / OS/2 表。
 * 查看器读上传的字体、字帖读内置字体与本机字体，用的都是这几段，所以单独放一层。
 */

/** 读内存里某个字面的中英文名，给 TTC 挑字面用 */
export function faceNameFromBuffer(dv, base) {
  try {
    const numTables = dv.getUint16(base + 4);
    let nameOff = 0, nameLen = 0;
    for (let i = 0; i < numTables; i++) {
      const o = base + 12 + i * 16;
      if (o + 16 > dv.byteLength) break;
      const tag = String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
      if (tag === 'name') { nameOff = dv.getUint32(o + 8); nameLen = dv.getUint32(o + 12); break; }
    }
    if (!nameOff || !nameLen || nameOff + nameLen > dv.byteLength) return { zh: '', en: '' };
    const count = dv.getUint16(nameOff + 2);
    const strOff = nameOff + dv.getUint16(nameOff + 4);
    let zh = '', en = '';
    for (let i = 0; i < count; i++) {
      const o = nameOff + 6 + i * 12;
      if (o + 12 > nameOff + nameLen) break;
      const plat = dv.getUint16(o);
      const lang = dv.getUint16(o + 4);
      const id = dv.getUint16(o + 6);
      const len = dv.getUint16(o + 8);
      const off = dv.getUint16(o + 10);
      if (id !== 1 && id !== 16) continue;
      const start = strOff + off;
      if (!len || start + len > dv.byteLength) continue;
      let s = '';
      for (let k = 0; k < len; k += 2) {
        s += String.fromCharCode((dv.getUint8(start + k) << 8) | dv.getUint8(start + k + 1));
      }
      s = s.replace(/\u0000/g, '').trim();
      if (!s) continue;
      if ([0x804, 0x404, 0x1004, 0x0C04, 0x1404].includes(lang) && /[\u3400-\u9FFF]/.test(s)) {
        if (!zh) zh = s;
      } else if (!en && plat === 3 && lang === 0x409) {
        en = s;
      }
    }
    return { zh, en };
  } catch (e) {
    return { zh: '', en: '' };
  }
}

/**
 * 把 TTC 里的一个 Face 重新拼成独立 sfnt（ttf / otf 皆可）。
 * 表数据原样搬运，只重算表目录偏移和 head.checkSumAdjustment。
 */
export function unwrapTtc(buffer, hint = '') {
  if (buffer.byteLength < 16) return null;
  const dv = new DataView(buffer);
  if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'ttcf') return null;

  const total = Math.min(dv.getUint32(8), 128) || 1;
  const offsets = [];
  for (let i = 0; i < total; i++) {
    const p = 12 + i * 4;
    if (p + 4 > dv.byteLength) break;
    offsets.push(dv.getUint32(p));
  }
  if (!offsets.length) return null;

  // 挑字面：名字和提示对得上的优先，否则第一个
  const h = String(hint || '').replace(/\.(ttf|otf|ttc|otc)$/i, '').toLowerCase();
  let idx = 0, bestScore = -1, bestName = '';
  offsets.forEach((base, i) => {
    const nm = faceNameFromBuffer(dv, base);
    let score = 0;
    const cand = `${nm.zh} ${nm.en}`.toLowerCase();
    if (h && cand.includes(h)) score += 3;
    if (h && nm.en && h.includes(nm.en.toLowerCase())) score += 2;
    if (!nm.zh) score -= 1;
    if (score > bestScore) { bestScore = score; idx = i; bestName = nm.zh || nm.en || ''; }
  });

  const base = offsets[idx];
  const numTables = dv.getUint16(base + 4);
  if (!numTables || base + 12 + numTables * 16 > dv.byteLength) return null;

  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const o = base + 12 + i * 16;
    tables.push({
      tag: [dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3)],
      checksum: dv.getUint32(o + 4),
      off: dv.getUint32(o + 8),
      len: dv.getUint32(o + 12)
    });
  }

  const align4 = (n) => (n + 3) & ~3;
  let size = 12 + numTables * 16;
  tables.forEach((t) => { size += align4(t.len); });

  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);
  const ver = dv.getUint32(base);
  ov.setUint32(0, ver);
  ov.setUint16(4, numTables);
  const pow = 2 ** Math.floor(Math.log2(numTables));
  ov.setUint16(6, pow * 16);                 // searchRange
  ov.setUint16(8, Math.log2(pow));           // entrySelector
  ov.setUint16(10, numTables * 16 - pow * 16); // rangeShift

  let pos = 12 + numTables * 16;
  let headOffset = -1;
  tables.forEach((t, i) => {
    const o = 12 + i * 16;
    out[o] = t.tag[0]; out[o + 1] = t.tag[1]; out[o + 2] = t.tag[2]; out[o + 3] = t.tag[3];
    ov.setUint32(o + 4, t.checksum);
    ov.setUint32(o + 8, pos);
    ov.setUint32(o + 12, t.len);
    if (t.tag[0] === 104 && t.tag[1] === 101 && t.tag[2] === 97 && t.tag[3] === 100) headOffset = pos;
    const src = new Uint8Array(buffer, t.off, t.len);
    out.set(src, pos);
    pos += align4(t.len);
  });

  // 重算 head.checkSumAdjustment，避免严格校验的软件判坏
  if (headOffset > 0 && headOffset + 12 <= size) {
    ov.setUint32(headOffset + 8, 0);
    let sum = 0;
    for (let i = 0; i < size; i += 4) {
      const w = (out[i] << 24) | (out[i + 1] << 16) | (out[i + 2] << 8) | out[i + 3];
      sum = (sum + (w >>> 0)) >>> 0;
    }
    ov.setUint32(headOffset + 8, (0xB1B0AFBA - sum) >>> 0);
  }

  return {
    buffer: out.buffer,
    index: idx,
    total: offsets.length,
    name: bestName,
    cff: ver === 0x4F54544F
  };
}

/** 读 font 的 name / OS/2 两张小表，拿本地化名字并判断是否中文字体 */
export async function readFontMeta(f) {
  const empty = { zh: '', en: f.family || '', cjk: false };
  let blob;
  try { blob = await f.blob(); } catch (e) { return empty; }

  // 先看字体集合头（.ttc 里可能打包了多个字面），拿到每个字面的表目录位置
  const head = await blob.slice(0, 64).arrayBuffer();
  if (head.byteLength < 12) return empty;
  const hv = new DataView(head);
  const tagAt = (b, o) => String.fromCharCode(b.getUint8(o), b.getUint8(o + 1), b.getUint8(o + 2), b.getUint8(o + 3));
  let dirOffsets = [];
  if (tagAt(hv, 0) === 'ttcf') {
    const n = Math.min(hv.getUint32(8), 16);
    const tail = n * 4 + 12 <= head.byteLength
      ? hv
      : new DataView(await blob.slice(0, 12 + n * 4).arrayBuffer());
    for (let i = 0; i < n; i++) dirOffsets.push(tail.getUint32(12 + i * 4));
  } else {
    dirOffsets = [0];
  }

  // 逐个字面读 name / OS/2，挑和浏览器给的 family 对得上的那个
  let best = null;
  for (const dirOff of dirOffsets) {
    const dir = await readFaceMeta(blob, dirOff);
    if (!dir) continue;
    const same = (x) => x && f.family && x.toLowerCase() === f.family.toLowerCase();
    dir.score = (same(dir.en) ? 2 : 0) + (same(dir.zh) ? 2 : 0) + (dir.en ? 1 : 0);
    if (!best || dir.score > best.score) best = dir;
    if (dir.score >= 2) break;
  }
  if (!best) return empty;

  const out = { zh: best.zh || '', en: best.en || f.family || '', cjk: best.cjk };
  if (out.zh && /[\u3400-\u9FFF]/.test(out.zh)) out.cjk = true;
  return out;
}

/** 读单个字面（TTC 集合里的一个或独立字体）的 name + OS/2 */
export async function readFaceMeta(blob, dirOff) {
  const headBuf = await blob.slice(dirOff, dirOff + 16).arrayBuffer();
  if (headBuf.byteLength < 16) return null;
  const hv = new DataView(headBuf);
  const numTables = hv.getUint16(4);
  if (!numTables || numTables > 512) return null;
  const dirBuf = await blob.slice(dirOff + 12, dirOff + 12 + numTables * 16).arrayBuffer();
  const dv = new DataView(dirBuf);
  const dirs = new Map();
  for (let i = 0; i < numTables; i++) {
    const o = i * 16;
    if (o + 16 > dv.byteLength) break;
    const tag = String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    dirs.set(tag, { off: dv.getUint32(o + 8), len: dv.getUint32(o + 12) });
  }

  const out = { zh: '', en: '', cjk: false };

  const os2 = dirs.get('OS/2');
  if (os2 && os2.len >= 58) {
    try {
      const ob = await blob.slice(os2.off, os2.off + Math.min(os2.len, 96)).arrayBuffer();
      const ov = new DataView(ob);
      if (ov.byteLength >= 58) {
        // ulUnicodeRange2 的 bit16 = CJK Unified Ideographs（总第 48 位）
        out.cjk = (ov.getUint32(46) & (1 << 16)) !== 0;
      }
    } catch (e) { /* 读不到就当没有 OS/2 */ }
  }

  const nameDir = dirs.get('name');
  if (nameDir && nameDir.len > 6 && nameDir.len < 200000) {
    try {
      const nb = await blob.slice(nameDir.off, nameDir.off + nameDir.len).arrayBuffer();
      const nv = new DataView(nb);
      const count = nv.getUint16(2);
      const strOff = nv.getUint16(4);
      let zhId1 = '', zhAny = '', en = '';
      for (let i = 0; i < count; i++) {
        const o = 6 + i * 12;
        if (o + 12 > nv.byteLength) break;
        const plat = nv.getUint16(o);
        const lang = nv.getUint16(o + 4);
        const id = nv.getUint16(o + 6);
        const len = nv.getUint16(o + 8);
        const off = nv.getUint16(o + 10);
        if (id !== 1 && id !== 16) continue;
        const start = strOff + off;
        if (len === 0 || start + len > nv.byteLength) continue;
        let s = '';
        if (plat === 3 || plat === 0) {
          for (let k = 0; k + 1 < len; k += 2) {
            s += String.fromCharCode((nv.getUint8(start + k) << 8) | nv.getUint8(start + k + 1));
          }
        } else if (plat === 1) {
          for (let k = 0; k < len; k++) s += String.fromCharCode(nv.getUint8(start + k));
        }
        s = s.replace(/\u0000/g, '').trim();
        if (!s) continue;
        const isZh = [0x804, 0x404, 0x1004, 0x0C04, 0x1404].includes(lang) && /[\u3400-\u9FFF]/.test(s);
        if (isZh) {
          if (id === 1 && !zhId1) zhId1 = s;
          if (!zhAny) zhAny = s;
        } else if (!en && ((plat === 3 && lang === 0x409) || plat === 1)) {
          en = s;
        }
      }
      out.zh = zhId1 || zhAny;
      out.en = en;
    } catch (e) { /* name 表读坏了也不影响选择 */ }
  }
  return out;
}
