/**
 * 查看器：TrueType 写出
 * 不依赖第三方库拼 sfnt：glyf / loca / cmap / head / maxp 等表逐个写。
 *
 * 方法里一律通过 this 访问实例状态；装到 FontViewer.prototype 上之后和核心类没有区别。
 */

import { mergeMethods } from '../core/mixin.js';

export function installTtf(FontViewer) {
  class TtfMethods {
  /* ================= TrueType 写出 =================
   * opentype.js 1.3.4 的 fontToTable 只会写 CFF（sfnt 头固定 OTTO），
   * 存成 .ttf 后 Windows 会判定「不是有效的字体」。所以这里自己拼一份最小
   * 但合法的 TrueType：glyf/loca + 必需的 head/hhea/maxp/hmtx/cmap/name/OS2/post，
   * 校验和与 checkSumAdjustment 都按规范算。
   */

  _buildTtf({ upm, ascender, descender, family, glyphs }) {
    const be = (n) => { const a = new Uint8Array(n); return { b: a, v: new DataView(a.buffer) }; };
    const pad4 = (n) => (n + 3) & ~3;
    const checksum = (buf) => {
      let sum = 0;
      const len = buf.length;
      for (let i = 0; i < len; i += 4) {
        const w = (buf[i] << 24 | (buf[i + 1] || 0) << 16 | (buf[i + 2] || 0) << 8 | (buf[i + 3] || 0)) >>> 0;
        sum = (sum + w) >>> 0;
      }
      return sum >>> 0;
    };

    // ---- 1. 路径 → 轮廓点（on / off curve）----
    const toContours = (path) => {
      const contours = [];
      let cur = null;
      const add = (x, y, on) => {
        const px = Math.round(x), py = Math.round(y);
        if (!cur) { cur = []; contours.push(cur); }
        const last = cur[cur.length - 1];
        if (last && last.x === px && last.y === py && last.on === on) return;
        cur.push({ x: px, y: py, on });
      };
      for (const cmd of (path && path.commands) || []) {
        if (cmd.type === 'M') { cur = []; contours.push(cur); add(cmd.x, cmd.y, true); }
        else if (cmd.type === 'L') add(cmd.x, cmd.y, true);
        else if (cmd.type === 'Q') { add(cmd.x1, cmd.y1, false); add(cmd.x, cmd.y, true); }
        else if (cmd.type === 'C') { add(cmd.x1, cmd.y1, false); add(cmd.x, cmd.y, true); }
        else if (cmd.type === 'Z') {
          if (cur && cur.length > 1) {
            const first = cur[0], last = cur[cur.length - 1];
            if (first.x === last.x && first.y === last.y) cur.pop();
          }
        }
      }
      // 闭合后首点必须在曲线上；不在就旋转到最近的 on-curve 点
      return contours.map((pts) => {
        if (pts.length < 2) return null;
        const k = pts.findIndex((p) => p.on);
        if (k < 0) return null;
        return k === 0 ? pts : pts.slice(k).concat(pts.slice(0, k));
      }).filter(Boolean);
    };

    const glyphData = [];        // 每个字形的 glyf 字节
    const metrics = [];          // { adv, lsb }
    let maxPoints = 0, maxContours = 0;

    const glyphPaths = [null, ...glyphs.map((g) => g)];  // [0] 是 .notdef
    const glyphCount = glyphPaths.length;

    for (let gi = 0; gi < glyphCount; gi++) {
      const item = glyphPaths[gi];
      const contours = item ? toContours(item.path) : [];
      const adv = item ? item.adv : Math.round(upm / 2);

      if (!contours.length) {
        glyphData.push(new Uint8Array(0));
        metrics.push({ adv, lsb: 0, xMax: 0, yMax: 0 });
        continue;
      }

      const pts = [];
      const ends = [];
      for (const c of contours) {
        for (const p of c) pts.push(p);
        ends.push(pts.length - 1);
      }
      maxPoints = Math.max(maxPoints, pts.length);
      maxContours = Math.max(maxContours, contours.length);

      const xMin = Math.min(...pts.map((p) => p.x));
      const yMin = Math.min(...pts.map((p) => p.y));
      const xMax = Math.max(...pts.map((p) => p.x));
      const yMax = Math.max(...pts.map((p) => p.y));

      // 每条轮廓的端点 + 指令长度 + 标志位
      const head = new Uint8Array(10 + ends.length * 2 + 2);
      const hv = new DataView(head.buffer);
      hv.setInt16(0, contours.length);
      hv.setInt16(2, xMin); hv.setInt16(4, yMin); hv.setInt16(6, xMax); hv.setInt16(8, yMax);
      ends.forEach((e, i) => hv.setUint16(10 + i * 2, e));
      hv.setUint16(10 + ends.length * 2, 0);

      const flags = new Uint8Array(pts.length);
      const xs = [], ys = [];
      let px = 0, py = 0;
      pts.forEach((p, i) => {
        let f = p.on ? 1 : 0;
        const dx = p.x - px, dy = p.y - py;
        px = p.x; py = p.y;
        if (dx === 0) f |= 0x10;
        else if (dx > -256 && dx < 256) { f |= 0x02; if (dx > 0) f |= 0x10; xs.push(Math.abs(dx)); }
        else { xs.push(dx); }
        if (dy === 0) f |= 0x20;
        else if (dy > -256 && dy < 256) { f |= 0x04; if (dy > 0) f |= 0x20; ys.push(Math.abs(dy)); }
        else { ys.push(dy); }
        flags[i] = f;
      });

      const xBytes = [], yBytes = [];
      let xi = 0, yi = 0;
      pts.forEach((p, i) => {
        const f = flags[i];
        if (f & 0x02) { xBytes.push(xs[xi++]); }
        else if (!(f & 0x10)) { const v = xs[xi++]; xBytes.push((v >> 8) & 255, v & 255); }
        if (f & 0x04) { yBytes.push(ys[yi++]); }
        else if (!(f & 0x20)) { const v = ys[yi++]; yBytes.push((v >> 8) & 255, v & 255); }
      });

      const total = head.length + flags.length + xBytes.length + yBytes.length;
      const out = new Uint8Array(pad4(total));
      out.set(head, 0);
      out.set(flags, head.length);
      out.set(Uint8Array.from(xBytes), head.length + flags.length);
      out.set(Uint8Array.from(yBytes), head.length + flags.length + xBytes.length);

      glyphData.push(out);
      metrics.push({ adv, lsb: xMin, xMax, yMax });
    }

    // ---- 2. glyf / loca ----
    let glyfLen = 0;
    const offsets = [0];
    for (const g of glyphData) { glyfLen += g.length; offsets.push(glyfLen); }
    const glyf = new Uint8Array(pad4(glyfLen));
    {
      let o = 0;
      for (const g of glyphData) { glyf.set(g, o); o += g.length; }
    }
    const loca = new Uint8Array((glyphCount + 1) * 4);
    {
      const lv = new DataView(loca.buffer);
      offsets.forEach((o, i) => lv.setUint32(i * 4, o));
    }

    // ---- 3. hmtx / hhea / maxp ----
    const hmtx = new Uint8Array(glyphCount * 4);
    {
      const hv = new DataView(hmtx.buffer);
      metrics.forEach((m, i) => { hv.setUint16(i * 4, m.adv); hv.setInt16(i * 4 + 2, m.lsb); });
    }
    const advMax = Math.max(...metrics.map((m) => m.adv));
    const lsbMin = Math.min(...metrics.map((m) => m.lsb));
    const rsbMin = Math.min(...metrics.map((m) => m.adv - m.xMax));
    const xMaxExt = Math.max(...metrics.map((m) => m.xMax));

    const hhea = be(36);
    hhea.v.setUint32(0, 0x00010000);
    hhea.v.setInt16(4, ascender);
    hhea.v.setInt16(6, descender);
    hhea.v.setInt16(8, 0);
    hhea.v.setUint16(10, advMax);
    hhea.v.setInt16(12, lsbMin);
    hhea.v.setInt16(14, rsbMin);
    hhea.v.setInt16(16, xMaxExt);
    hhea.v.setInt16(18, 1);
    hhea.v.setInt16(34, glyphCount);

    const maxp = be(32);
    maxp.v.setUint32(0, 0x00010000);
    maxp.v.setUint16(4, glyphCount);
    maxp.v.setUint16(6, maxPoints);
    maxp.v.setUint16(8, maxContours);
    maxp.v.setUint16(10, 0);
    maxp.v.setUint16(12, 0);
    maxp.v.setUint16(14, 2);

    // ---- 4. cmap：format 4（BMP）+ format 12（全部）----
    const mapping = [{ cp: 0, gid: 0 }];
    glyphs.forEach((g, i) => mapping.push({ cp: g.cp, gid: i + 1 }));
    const chars = mapping.filter((m) => m.cp > 0).sort((a, b) => a.cp - b.cp);

    // format 4
    const segs = chars.filter((c) => c.cp < 0xFFFF);
    const segCount = segs.length + 1;               // 末尾 0xFFFF 段
    const hasGlyphArray = true;
    const f4Len = 16 + segCount * 8 + (hasGlyphArray ? segCount * 2 : 0);
    const f4 = new Uint8Array(f4Len);
    {
      const v = new DataView(f4.buffer);
      v.setUint16(0, 4);
      v.setUint16(2, f4Len);
      v.setUint16(4, 0);
      v.setUint16(6, segCount * 2);
      const pow = Math.pow(2, Math.floor(Math.log2(segCount)));
      v.setUint16(8, pow * 2);
      v.setUint16(10, Math.log2(pow));
      v.setUint16(12, segCount * 2 - pow * 2);
      const endBase = 14;
      const startBase = endBase + segCount * 2 + 2;
      const deltaBase = startBase + segCount * 2;
      const rangeBase = deltaBase + segCount * 2;
      segs.forEach((c, i) => {
        v.setUint16(endBase + i * 2, c.cp);
        v.setUint16(startBase + i * 2, c.cp);
        v.setUint16(deltaBase + i * 2, 0);
        // 单字一段，idDelta 不用；idRangeOffset 统一指向 glyphIdArray 的起点
        v.setUint16(rangeBase + i * 2, segCount * 2);
        v.setUint16(rangeBase + segCount * 2 + i * 2, c.gid);
      });
      const last = segCount - 1;
      v.setUint16(endBase + last * 2, 0xFFFF);
      v.setUint16(startBase + last * 2, 0xFFFF);
      v.setUint16(deltaBase + last * 2, 1);
      v.setUint16(rangeBase + last * 2, 0);
    }

    // format 12
    const groups = [];
    for (const c of chars) {
      const g = groups[groups.length - 1];
      if (g && c.cp === g.end + 1 && c.gid === g.gid + (c.cp - g.start)) g.end = c.cp;
      else groups.push({ start: c.cp, end: c.cp, gid: c.gid });
    }
    const f12Len = 16 + groups.length * 12;
    const f12 = new Uint8Array(f12Len);
    {
      const v = new DataView(f12.buffer);
      v.setUint16(0, 12);
      v.setUint16(2, 0);
      v.setUint32(4, f12Len);
      v.setUint32(8, 0);
      v.setUint32(12, groups.length);
      groups.forEach((g, i) => {
        const o = 16 + i * 12;
        v.setUint32(o, g.start);
        v.setUint32(o + 4, g.end);
        v.setUint32(o + 8, g.gid);
      });
    }

    const cmapLen = 4 + 16 + f4.length + f12.length;
    const cmap = new Uint8Array(cmapLen);
    {
      const v = new DataView(cmap.buffer);
      v.setUint16(0, 0);                     // version
      v.setUint16(2, 2);                     // numTables
      // 记录 1：Windows BMP（format 4）
      v.setUint16(4, 3); v.setUint16(6, 1); v.setUint32(8, 20);
      // 记录 2：Windows 全字符集（format 12）
      v.setUint16(12, 3); v.setUint16(14, 10); v.setUint32(16, 20 + f4.length);
      cmap.set(f4, 20);
      cmap.set(f12, 20 + f4.length);
    }

    // ---- 5. name ----
    const nameRecs = [
      [1, family], [2, 'Regular'], [3, `${family};Regular;1.0`], [4, `${family} Regular`],
      [5, 'Version 1.0'], [6, family.replace(/\s/g, '') + '-Regular']
    ];
    const enc = (str) => {
      const out = [];
      for (const ch of str) {
        const c = ch.codePointAt(0);
        if (c < 0x10000) out.push(c >> 8, c & 255);
        else {
          const v = c - 0x10000;
          out.push(0xD8 | ((v >> 18) & 3), (v >> 10) & 255, 0xDC | ((v >> 8) & 3), v & 255);
        }
      }
      return Uint8Array.from(out);
    };
    const strings = nameRecs.map(([id, s]) => ({ id, bytes: enc(s) }));
    const strLen = strings.reduce((n, s) => n + s.bytes.length, 0);
    const name = new Uint8Array(6 + nameRecs.length * 12 + strLen);
    {
      const v = new DataView(name.buffer);
      v.setUint16(0, 0);
      v.setUint16(2, nameRecs.length);
      v.setUint16(4, 6 + nameRecs.length * 12);
      let off = 0;
      strings.forEach((s, i) => {
        const o = 6 + i * 12;
        v.setUint16(o, 3); v.setUint16(o + 2, 1); v.setUint16(o + 4, 0x409);
        v.setUint16(o + 6, s.id);
        v.setUint16(o + 8, s.bytes.length);
        v.setUint16(o + 10, off);
        name.set(s.bytes, 6 + nameRecs.length * 12 + off);
        off += s.bytes.length;
      });
    }

    // ---- 6. OS/2 v4 ----
    const winAsc = Math.max(ascender, 0);
    const winDesc = Math.max(-descender, 0);
    const firstCp = chars.length ? chars[0].cp : 0x20;
    const lastCp = chars.length ? chars[chars.length - 1].cp : 0x20;
    const hasCjk = chars.some((c) => c.cp >= 0x4E00 && c.cp <= 0x9FFF);

    const os2 = be(96);
    os2.v.setUint16(0, 4);
    os2.v.setInt16(2, Math.round(advMax * 0.5));
    os2.v.setUint16(4, 400);
    os2.v.setUint16(6, 5);
    os2.v.setInt16(10, Math.round(upm * 0.65));
    os2.v.setInt16(12, Math.round(upm * 0.6));
    os2.v.setInt16(16, Math.round(upm * 0.14));
    os2.v.setInt16(18, Math.round(upm * 0.65));
    os2.v.setInt16(20, Math.round(upm * 0.6));
    os2.v.setInt16(24, Math.round(upm * 0.48));
    os2.v.setInt16(26, Math.round(upm * 0.05));
    os2.v.setInt16(28, Math.round(upm * 0.26));
    os2.v.setUint32(42, 1);
    os2.v.setUint32(46, hasCjk ? (1 << 16) : 0);
    os2.b.set([0x4E, 0x4F, 0x4E, 0x45], 58);          // 'NONE'
    os2.v.setUint16(62, 0x40);                        // REGULAR
    os2.v.setUint16(64, Math.min(firstCp, 0xFFFF));
    os2.v.setUint16(66, Math.min(lastCp, 0xFFFF));
    os2.v.setInt16(68, ascender);
    os2.v.setInt16(70, descender);
    os2.v.setInt16(72, 0);
    os2.v.setUint16(74, winAsc);
    os2.v.setUint16(76, winDesc);
    os2.v.setUint32(78, 1);
    os2.v.setInt16(86, Math.round(ascender * 0.5));
    os2.v.setInt16(88, Math.round(ascender * 0.7));
    os2.v.setUint16(90, 0);
    os2.v.setUint16(92, 32);
    os2.v.setUint16(94, 1);

    // ---- 7. post v3 ----
    const post = be(32);
    post.v.setUint32(0, 0x00030000);
    post.v.setInt16(8, Math.round(-upm * 0.1));
    post.v.setInt16(10, Math.round(upm * 0.05));

    // ---- 8. head ----
    const head = be(54);
    head.v.setUint32(0, 0x00010000);
    head.v.setUint32(4, 0x00010000);
    head.v.setUint32(12, 0x5F0F3CF5);
    head.v.setUint16(16, 0x000B);
    head.v.setUint16(18, upm);
    const now = Math.floor(Date.now() / 1000) + 2082844800;   // 1904 起算
    head.v.setUint32(20, 0);
    head.v.setUint32(24, now);
    head.v.setUint32(28, 0);
    head.v.setUint32(32, now);
    const xMinAll = Math.min(0, ...metrics.map((m, i) => m.lsb));
    const yMinAll = 0;
    head.v.setInt16(36, xMinAll);
    head.v.setInt16(38, -winDesc);
    head.v.setInt16(40, Math.max(0, ...metrics.map((m) => m.lsb + m.adv)));
    head.v.setInt16(42, Math.max(ascender, 0));
    head.v.setUint16(46, 8);
    head.v.setInt16(48, 2);
    head.v.setInt16(50, 1);                            // loca 用 long 格式
    head.v.setInt16(52, 0);

    // ---- 9. 组装 sfnt ----
    const tables = [
      ['OS/2', os2.b], ['cmap', cmap], ['glyf', glyf], ['head', head.b],
      ['hhea', hhea.b], ['hmtx', hmtx], ['loca', loca], ['maxp', maxp.b],
      ['name', name], ['post', post.b]
    ].sort((a, b) => (a[0] < b[0] ? -1 : 1));

    const numTables = tables.length;
    let offset = 12 + numTables * 16;
    const records = tables.map(([tag, data]) => {
      const rec = { tag, data, offset, length: data.length, sum: checksum(data) };
      offset = pad4(offset + data.length);
      return rec;
    });

    const out = new Uint8Array(offset);
    const ov = new DataView(out.buffer);
    ov.setUint32(0, 0x00010000);
    ov.setUint16(4, numTables);
    const pow = Math.pow(2, Math.floor(Math.log2(numTables)));
    ov.setUint16(6, pow * 16);
    ov.setUint16(8, Math.log2(pow));
    ov.setUint16(10, numTables * 16 - pow * 16);

    records.forEach((r, i) => {
      const o = 12 + i * 16;
      for (let k = 0; k < 4; k++) out[o + k] = r.tag.charCodeAt(k);
      ov.setUint32(o + 4, r.sum);
      ov.setUint32(o + 8, r.offset);
      ov.setUint32(o + 12, r.length);
      out.set(r.data, r.offset);
    });

    const headRec = records.find((r) => r.tag === 'head');
    const adj = (0xB1B0AFBA - checksum(out)) >>> 0;
    ov.setUint32(headRec.offset + 8, adj);

    return out.buffer;
  }

  /**
   * CFF 字体给的是三次贝塞尔，TrueType 只认二次曲线。
   * 每段三次曲线先在中点拆成两段，再各用一条二次曲线逼近，长笔画也不会塌。
   */
  _toQuadratic(path) {
    const out = new opentype.Path();
    let cx = 0, cy = 0, sx = 0, sy = 0;
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const addQuad = (p0, c1, c2, p3) => {
      const qx = (3 * c1[0] + 3 * c2[0] - p0[0] - p3[0]) / 4;
      const qy = (3 * c1[1] + 3 * c2[1] - p0[1] - p3[1]) / 4;
      out.quadraticCurveTo(qx, qy, p3[0], p3[1]);
    };

    for (const cmd of path.commands) {
      if (cmd.type === 'M') {
        out.moveTo(cmd.x, cmd.y);
        cx = sx = cmd.x; cy = sy = cmd.y;
      } else if (cmd.type === 'L') {
        out.lineTo(cmd.x, cmd.y);
        cx = cmd.x; cy = cmd.y;
      } else if (cmd.type === 'Q') {
        out.quadraticCurveTo(cmd.x1, cmd.y1, cmd.x, cmd.y);
        cx = cmd.x; cy = cmd.y;
      } else if (cmd.type === 'C') {
        const p0 = [cx, cy];
        const c1 = [cmd.x1, cmd.y1];
        const c2 = [cmd.x2, cmd.y2];
        const p3 = [cmd.x, cmd.y];
        const a1 = mid(p0, c1);
        const a2 = mid(c1, c2);
        const a3 = mid(c2, p3);
        const b1 = mid(a1, a2);
        const b2 = mid(a2, a3);
        const m = mid(b1, b2);
        addQuad(p0, a1, b1, m);
        addQuad(m, b2, a3, p3);
        cx = p3[0]; cy = p3[1];
      } else if (cmd.type === 'Z') {
        out.close();
        cx = sx; cy = sy;
      }
    }
    return out;
  }

  }

  mergeMethods(TtfMethods, FontViewer);
}

/**
 * 不装到查看器上的写法：子集生成这类没有 FontViewer 实例的地方，
 * 拿一个空壳把 glyf 写出与曲线降阶装上直接用，避免第二份实现。
 */
let shell = null;
export function ttfWriter() {
  if (!shell) {
    class Shell {}
    installTtf(Shell);
    shell = new Shell();
  }
  return shell;
}
