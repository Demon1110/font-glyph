/**
 * 查看器：形近字检测
 * 按轮廓栅格化后的哈希分组，找出「长得像」的字。
 *
 * 方法里一律通过 this 访问实例状态；装到 FontViewer.prototype 上之后和核心类没有区别。
 */

import { mergeMethods } from '../core/mixin.js';

/** 16 位汉明重量查表：整站只建一次，和字体无关 */
let POP16_TABLE = null;

function popcount16() {
  if (POP16_TABLE) return POP16_TABLE;
  const p8 = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p8[i] = (i & 1) + p8[i >> 1];
  const t = new Uint8Array(65536);
  for (let i = 0; i < 65536; i++) t[i] = p8[i & 255] + p8[i >> 8];
  POP16_TABLE = t;
  return t;
}

export function installSimilar(FontViewer) {
  class SimilarMethods {
  /* ================= 形近字检测 =================
   * 每个字形画进 24×24 的画布，按像素透明度取 576 位指纹，同时记下墨量（亮起来的像素数）。
   * 比对是「按墨量排序 + 滑动窗口 + 逐段汉明距离 + 提前退出」：墨量差超过 30 的对不可能相似，
   * 排好序后每个字形只需要和后面一小段比；距离一旦累加超阈值就立刻放弃这一对。
   * 早先版本用「192 位分块完全相等」做桶来省比较，对笔画细碎、全局都有细微差异的书体
   * （篆书、手写体）几乎必漏——907 个字形里真正相似的有 3 万多对，能落进同一个桶的只有 1 对。
   * 最后只收「互为最近邻」的成对结果——不用并查集，避免「甲像乙、乙像丙」把一整片
   * 同偏旁的字串成几十个成员的大杂烩。
   */

  _glyphHash(gid) {
    const cached = this._hashCache.get(gid);
    if (cached) return cached;

    const N = 24;
    if (!this._hCanvas) {
      this._hCanvas = document.createElement('canvas');
      this._hCanvas.width = N;
      this._hCanvas.height = N;
      this._hCtx = this._hCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = this._hCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, N, N);

    const glyph = this.font.glyphs.get(gid);
    const upm = this.font.unitsPerEm || 1000;
    const size = N * 0.94;
    const scale = size / upm;
    const adv = (glyph.advanceWidth || upm) * scale;
    const x = Math.max(0.5, (N - adv) / 2);
    const y = (N + size * 0.76) / 2;
    try {
      const p = glyph.getPath(x, y, size);
      p.fill = '#000';
      p.draw(ctx);
    } catch (e) { /* 画不出就当空轮廓 */ }

    const data = ctx.getImageData(0, 0, N, N).data;
    const bits = new Uint8Array((N * N) >> 3);
    let ink = 0;
    for (let i = 0; i < N * N; i++) {
      if (data[i * 4 + 3] > 60) {
        bits[i >> 3] |= 1 << (i & 7);
        ink++;
      }
    }
    const hash = { bits, ink };
    this._hashCache.set(gid, hash);
    return hash;
  }

  async _detectSimilar() {
    if (!this.font) return;
    if (this._simRunning) {
      this.similarModal.hidden = false;
      this._syncBodyScroll();
      return;
    }
    this.similarModal.hidden = false;
    this._syncBodyScroll();
    // 同一个字体已经算过：指纹和比对都省掉，直接重画上次的结果
    if (this._simResult) {
      this._paintSimilar(this._simResult);
      return;
    }
    this._simRunning = true;
    this.similarBtn.disabled = true;
    this.similarBtn.textContent = '检测中…';
    this.similarModal.hidden = false;
    this._syncBodyScroll();
    this.similarList.innerHTML = '';
    this.similarSub.textContent = '正在逐个字形算 24×24 轮廓指纹，只跑一次，换字体才算重来…';

    const token = (this._simToken = (this._simToken || 0) + 1);
    const gidList = [];
    const seen = new Set();
    for (const cp of this.allCodePoints) {
      if (!this._isCJK(cp)) continue;
      const gid = this.cpToGid.get(cp);
      if (gid === undefined || seen.has(gid)) continue;
      seen.add(gid);
      if (this._isBlankGid(gid)) continue;
      gidList.push(gid);
    }

    let i = 0;
    const total = gidList.length;
    await new Promise((resolve) => {
      const step = () => {
        if (token !== this._simToken) { resolve(); return; }
        const start = performance.now();
        do { this._glyphHash(gidList[i++]); } while (i < total && performance.now() - start < 12);
        if (i < total) {
          const pct = Math.round((i / total) * 100);
          this.similarBtn.textContent = `检测中 ${pct}%`;
          this.similarSub.textContent = `轮廓指纹 ${i.toLocaleString()} / ${total.toLocaleString()}…`;
          this._idle(step);
        } else {
          resolve();
        }
      };
      step();
    });
    if (token !== this._simToken) {
      this._simRunning = false;
      this.similarBtn.disabled = false;
      this.similarBtn.textContent = '形近字检测';
      return;
    }

    this.similarSub.textContent = '指纹算完，正在比对…';
    await new Promise((r) => setTimeout(r, 0));

    const BITS = 576;
    const THRESH = 84;                    // 差 84 位以内（≈ 85% 相似）才算形近
    const INK_TOL = 30;                   // 墨量差太多直接跳过，省掉大量无意义比较
    const n = gidList.length;
    const best = new Array(n).fill(null);

    // 指纹打成 32 位字：18 个 word 覆盖 576 位，比对时按 word 逐段累加、超阈值就提前退出
    const words = new Int32Array(n * 18);
    const ink = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const h = this._hashCache.get(gidList[i]);
      ink[i] = h.ink;
      for (let w = 0; w < 18; w++) {
        words[i * 18 + w] = h.bits[w * 4] | (h.bits[w * 4 + 1] << 8)
          | (h.bits[w * 4 + 2] << 16) | (h.bits[w * 4 + 3] << 24);
      }
    }
    // 按墨量排序：墨量差超 30 的对根本不可能相似，排序后扫一个滑动窗口就够
    const byInk = Array.from({ length: n }, (_, i) => i).sort((a, b) => ink[a] - ink[b]);

    const POP16 = popcount16();

    let pairs = 0;
    await new Promise((resolve) => {
      let pa = 0;
      const step = () => {
        if (token !== this._simToken) { resolve(); return; }
        const start = performance.now();
        while (pa < n && performance.now() - start < 12) {
          const a = byInk[pa];
          const base = a * 18;
          const ia = ink[a];
          for (let pb = pa + 1; pb < n; pb++) {
            const b = byInk[pb];
            if (ink[b] - ia > INK_TOL) break;   // 后面只会更黑
            pairs++;
            const bb = b * 18;
            let d = 0;
            for (let w = 0; w < 18; w++) {
              const x = words[base + w] ^ words[bb + w];
              d += POP16[x & 0xffff] + POP16[(x >>> 16) & 0xffff];
              if (d > THRESH) break;
            }
            if (d > THRESH) continue;
            if (!best[a] || d < best[a].d) best[a] = { d, o: b };
            if (!best[b] || d < best[b].d) best[b] = { d, o: a };
          }
          pa++;
        }
        if (pa < n) {
          this.similarSub.textContent = `比对 ${pa.toLocaleString()} / ${n.toLocaleString()} 个字形（已比 ${pairs.toLocaleString()} 对）…`;
          this._idle(step);
        } else {
          resolve();
        }
      };
      step();
    });

    // 中途换了字体：这批指纹属于旧字体，结果直接丢掉，别写进新字体的缓存
    if (token !== this._simToken) {
      this._simRunning = false;
      this.similarBtn.disabled = false;
      this.similarBtn.textContent = '形近字检测';
      this.similarSub.textContent = '字体已切换，重新点一次「形近字检测」。';
      return;
    }

    // 互为最近邻才收：单向的「A 觉得像 B」多半只是同偏旁
    const picked = [];
    const cpOf = (gid) => (this.glyphToCodepoints.get(gid) || [])[0];
    for (let a = 0; a < best.length; a++) {
      const b = best[a];
      if (!b || b.o <= a) continue;
      const back = best[b.o];
      if (!back || back.o !== a) continue;
      const ca = cpOf(gidList[a]);
      const cb = cpOf(gidList[b.o]);
      picked.push({ a, b: b.o, d: Math.min(b.d, back.d), same: ca != null && ca === cb });
    }
    // 先「像但不同」——最有意思；再「完全同形」——不同字共用一套轮廓；同字重复压最后
    const rank = (p) => (p.same ? 2 : p.d === 0 ? 1 : 0);
    picked.sort((x, y) => (rank(x) - rank(y)) || (x.d - y.d));

    this._simResult = { picked, gidList, total, pairs };
    this._paintSimilar(this._simResult);

    this._simRunning = false;
    this.similarBtn.disabled = false;
    this.similarBtn.textContent = '形近字检测';
  }

  /** 把结果画出来；检测本身只跑一次，再次打开同一个字体直接走这里 */
  _paintSimilar({ picked, gidList, total, pairs }) {
    const BITS = 576;
    const repeats = picked.filter((p) => p.same).length;
    const twins = picked.filter((p) => !p.same && p.d === 0).length;
    this.similarSub.innerHTML = total > 0
      ? `扫描 ${total.toLocaleString()} 个字形（汉字、有轮廓），先按墨量圈出 ${pairs.toLocaleString()} 对候选，` +
        `找到 <b>${picked.length}</b> 对（互为最像，相似度 ≥ 85%）` +
        (twins ? `，其中 ${twins} 对完全同形（异字共用轮廓）` : '') +
        (repeats ? `、${repeats} 对同字重复` : '') +
        (picked.length > 40 ? '，下面列前 40 对' : '') + '。'
      : '这个字体没有可用于比对的汉字字形。';

    if (!picked.length) {
      this.similarList.innerHTML = '<div class="sec-empty">没有发现形近字形，说明这款字体每个字的轮廓都挺独立。</div>';
      return;
    }

    this.similarList.innerHTML = '';
    const dpr = this._dpr();
    picked.slice(0, 40).forEach((pair, gi) => {
      const box = document.createElement('div');
      box.className = 'similar-group';
      const head = document.createElement('div');
      head.className = 'similar-group-head';
      const sim = ((1 - pair.d / BITS) * 100).toFixed(1);
      head.innerHTML = `<span>第 ${gi + 1} 对</span><span class="pct">${
        pair.same ? '同字重复' : pair.d === 0 ? '完全同形' : `相似 ${sim}%`
      }</span>`;
      const items = document.createElement('div');
      items.className = 'similar-items';

      [pair.a, pair.b].forEach((k) => {
        const gid = gidList[k];
        const cps = this.glyphToCodepoints.get(gid) || [];
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'sim-item';
        item.title = cps.map((cp) => `U+${this._hex(cp)}`).join(' / ');

        const size = 52;
        const cv = document.createElement('canvas');
        cv.width = size * dpr;
        cv.height = size * dpr;
        cv.style.width = size + 'px';
        cv.style.height = size + 'px';
        this._paintGlyph(this.font.glyphs.get(gid), cv.getContext('2d'), size, dpr, false);

        const cap = document.createElement('span');
        cap.className = 'c';
        cap.textContent = cps.length ? String.fromCodePoint(cps[0]) : '—';
        const code = document.createElement('span');
        code.className = 'cp';
        code.textContent = cps.length ? `U+${this._hex(cps[0])}` : '';
        item.appendChild(cv);
        item.appendChild(cap);
        item.appendChild(code);
        item.addEventListener('click', () => {
          if (!cps.length) return;
          // 详情直接叠在「形近字」弹窗之上：不关列表、不动主网格，关掉详情还能接着看下一对
          this.openDetail(cps[0]);
        });
        items.appendChild(item);
        if (k === pair.a) {
          const arrow = document.createElement('span');
          arrow.className = 'sim-arrow';
          arrow.textContent = '↔';
          items.appendChild(arrow);
        }
      });

      box.appendChild(head);
      box.appendChild(items);
      this.similarList.appendChild(box);
    });
  }

  /** 选中并滚到某个码点（深链、拼音、形近字共用） */
  }

  mergeMethods(SimilarMethods, FontViewer);
}
