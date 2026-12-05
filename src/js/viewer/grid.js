/**
 * 查看器：字形网格
 * 按块挂载 + 可视区窗口化渲染，四万字字体也不卡。
 *
 * 方法里一律通过 this 访问实例状态；装到 FontViewer.prototype 上之后和核心类没有区别。
 */

import { mergeMethods } from '../core/mixin.js';

export function installGrid(FontViewer) {
  class GridMethods {
  /* ================= 渲染网格（分块 + 可视区窗口化） ================= */

  /** 调整字形格大小：重设排版变量并按新尺寸重绘 */
  setTileSize(size) {
    const next = Math.min(this.TILE_MAX, Math.max(this.TILE_MIN, size));
    if (next === this.tileSize) return;
    this.tileSize = next;
    this.applyTileMetrics();
    if (this.font) this.renderGrid(true);
  }

  /** 只改 CSS 变量；尺寸变化时整体重绘，不再逐个节点写内联样式 */
  applyTileMetrics() {
    const size = this.tileSize;
    this.gridEl.style.setProperty('--tile-min', `${size + 14}px`);
    this.gridEl.style.setProperty('--tile-font', `${Math.max(10, Math.round(size * 0.19))}px`);
    this.gridEl.style.setProperty('--tile-pad-t', `${Math.round(size * 0.13)}px`);
    this.gridEl.style.setProperty('--tile-pad-b', `${Math.round(size * 0.11)}px`);
    this.gridEl.classList.toggle('is-compact', size < 60);
    this.zoomOutBtn.disabled = size <= this.TILE_MIN;
    this.zoomInBtn.disabled = size >= this.TILE_MAX;
  }

  /**
   * 画布的像素倍率。3x 屏上按原值会画出 234×234 的小 canvas，
   * 内存和绘制成本翻倍，而 78px 的格子里肉眼几乎分不出来，所以封顶 2x。
   */
  _dpr() {
    return Math.min(window.devicePixelRatio || 1, 2);
  }

  /**
   * 码点 → 列表下标。选中、键盘移动、详情关闭后回填指针都要用，
   * 四万条上每次 findIndex 一遍太浪费，按当前列表懒建一份索引（列表换了就重建）。
   */
  _indexOfCp(cp) {
    if (this._cpIndexOfList !== this._list) {
      const map = new Map();
      const list = this._list || [];
      for (let i = 0; i < list.length; i++) {
        const c = this._cpOfEntry(list[i]);
        // 与 findIndex 语义一致：同一个码点出现多次取第一次
        if (c !== null && c !== undefined && !map.has(c)) map.set(c, i);
      }
      this._cpIndex = map;
      this._cpIndexOfList = list;
    }
    const idx = this._cpIndex.get(cp);
    return idx === undefined ? -1 : idx;
  }

  /**
   * 渲染网格。
   * 不再把所有字格一次性塞进 DOM：先渲染第一块量出块高，其余块用等高占位撑开滚动条，
   * 滚动到附近时才真正建节点，离开视野就回收。这样哪怕 4 万个字形，DOM 里也只有几百个。
   */
  renderGrid(keepScroll) {
    const list = this._filteredEntries();
    this._list = list;
    // 列表变了，键盘指针按码点重新定位（筛掉、换视图都不至于乱跳）
    this.selIdx = this.selCp === null ? -1 : this._indexOfCp(this.selCp);
    this.gridCountEl.textContent = list.length;
    this.gridTitleEl.textContent = this.viewMode === 'glyph' ? '字形列表' : '字符列表';
    this.gridHintEl.textContent =
      (this.hideBlank ? '已隐藏空字形 · ' : '') +
      (this.viewMode === 'glyph' ? '点击查看该字形对应的全部字符' : '点击查看写法与共用字符') +
      (this._hasVariantBadges ? ' · 左上角绿标为该字写法数' : '');
    this.emptyState.hidden = list.length > 0;
    this.applyTileMetrics();

    this.renderToken++;
    const prevScroll = keepScroll ? this.gridEl.scrollTop : 0;
    this.gridEl.innerHTML = '';
    this._nodes = [];
    this._queue = [];
    this._nChunks = 0;
    this._chunkH = 0;
    this._rowsFull = 0;
    this._cols = 1;
    this.gridEl.scrollTop = 0;
    if (!list.length) return;

    if (!this.gridEl.clientWidth) {
      // 面板刚取消 hidden，宽度可能还没量出来，下一帧再试
      if (!this.panel.hidden) requestAnimationFrame(() => this.renderGrid(keepScroll));
      return;
    }

    this._layoutChunks();
    if (prevScroll) this.gridEl.scrollTop = prevScroll;
    this._syncWindow();
  }

  /** 建骨架：第一块真渲染，测量块高与列数，其余全部铺占位块 */
  _layoutChunks() {
    const total = this._list.length;
    const n = Math.ceil(total / this.CHUNK);
    const cs = getComputedStyle(this.gridEl);
    this._chunkGap = parseFloat(cs.rowGap) || 8;
    this._nChunks = n;

    const first = this._mountChunk(0);
    this._chunkH = first.offsetHeight;
    this._cols = this._countCols(first);
    this._rowsFull = this._rowsFor(this.CHUNK);

    const frag = document.createDocumentFragment();
    for (let i = 1; i < n; i++) {
      const ph = this._placeholder(i);
      frag.appendChild(ph);
      this._nodes[i] = ph;
    }
    this.gridEl.appendChild(frag);
  }

  /** 第一行有几个格子，用来估算行数与块高 */
  _countCols(chunk) {
    const kids = chunk.children;
    if (!kids.length) return 1;
    const top = kids[0].offsetTop;
    let n = 1;
    for (let i = 1; i < kids.length; i++) {
      if (kids[i].offsetTop === top) n++;
      else break;
    }
    return n;
  }

  _rowsFor(count) {
    return Math.max(1, Math.ceil(count / (this._cols || 1)));
  }

  /** 单行（含行间距）的高度 */
  _rowPitch() {
    const rows = this._rowsFull || 1;
    return (this._chunkH + this._chunkGap) / rows;
  }

  /** 一整块的高度（含块间距），滚动位置按它换算 */
  _chunkPitch() {
    return (this._rowsFull || 1) * this._rowPitch();
  }

  /** 按当前容器宽度估算列数，仅用于判断是否需要重排 */
  _estimateCols() {
    const cs = getComputedStyle(this.gridEl);
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const gap = parseFloat(cs.columnGap) || 8;
    const min = this.tileSize + 14;
    const w = this.gridEl.clientWidth - pad;
    return Math.max(1, Math.floor((w + gap) / (min + gap)));
  }

  _placeholder(i) {
    const d = document.createElement('div');
    d.className = 'grid-chunk is-placeholder';
    d.dataset.chunk = i;
    const start = i * this.CHUNK;
    const count = Math.min(this.CHUNK, this._list.length - start);
    const h = this._rowsFor(count) * this._rowPitch() - this._chunkGap;
    d.style.height = `${Math.max(56, h)}px`;
    return d;
  }

  /** 真正把一块渲染出来，替换掉同位置占位块 */
  _mountChunk(i) {
    const start = i * this.CHUNK;
    const seg = this._list.slice(start, start + this.CHUNK);
    const dpr = this._dpr();
    const chunk = document.createElement('div');
    chunk.className = 'grid-chunk';
    chunk.dataset.chunk = i;

    for (const e of seg) {
      const tile = e.type === 'cp' ? this._createCharTile(e.cp, dpr) : this._createGlyphTile(e, dpr);
      if (tile) chunk.appendChild(tile);
    }

    const old = this._nodes[i];
    if (old && old.parentNode === this.gridEl) this.gridEl.replaceChild(chunk, old);
    else this.gridEl.appendChild(chunk);
    this._nodes[i] = chunk;
    return chunk;
  }

  /** 回收远离视野的块，换成等高占位，位置不跳 */
  _releaseChunk(i) {
    const node = this._nodes[i];
    if (!node || node.classList.contains('is-placeholder')) return;
    const ph = this._placeholder(i);
    this.gridEl.replaceChild(ph, node);
    this._nodes[i] = ph;
  }

  /** 按当前滚动位置算需要保留的块区间 */
  _syncWindow() {
    if (!this._chunkH || !this._nChunks) return;
    const el = this.gridEl;
    const pitch = this._chunkPitch();
    const viewH = el.clientHeight || 600;
    const y = el.scrollTop;
    const from = Math.max(0, Math.floor((y - viewH) / pitch));
    const to = Math.min(this._nChunks - 1, Math.floor((y + viewH * 2) / pitch) + 1);
    const keepFrom = Math.max(0, from - 1);
    const keepTo = Math.min(this._nChunks - 1, to + 1);

    for (let i = 0; i < this._nChunks; i++) {
      if (i >= keepFrom && i <= keepTo) continue;
      const node = this._nodes[i];
      if (node && !node.classList.contains('is-placeholder')) this._releaseChunk(i);
    }

    // 缺的块排队逐帧补，避免一次建太多卡住
    const need = [];
    for (let i = from; i <= to; i++) {
      const node = this._nodes[i];
      if (node && node.classList.contains('is-placeholder')) need.push(i);
    }
    if (need.length) {
      this._queue = need;
      this._pump();
    }
  }

  _pump() {
    if (this._pumpId) return;
    const step = () => {
      this._pumpId = 0;
      const i = this._queue.shift();
      if (i === undefined) return;
      const node = this._nodes[i];
      if (node && node.classList.contains('is-placeholder')) this._mountChunk(i);
      if (this._queue.length) this._pumpId = requestAnimationFrame(step);
    };
    this._pumpId = requestAnimationFrame(step);
  }

  _createCharTile(cp, dpr) {
    const gid = this.cpToGid.get(cp);
    if (gid === undefined) return null;

    const wrap = this._tileWrap(this.font.glyphs.get(gid), dpr, this._isBlankGid(gid));
    if (!wrap) return null;

    const ch = String.fromCodePoint(cp);
    return this._decorateTile(wrap, {
      cp,
      gid,
      shared: (this.glyphToCodepoints.get(gid) || []).length,
      label: ch,
      code: 'U+' + this._hex(cp),
      title: (vcount) => `${ch}　U+${this._hex(cp)}${vcount > 1 ? `　${vcount} 种写法` : ''}　点击查看写法`
    });
  }

  _createGlyphTile(entry, dpr) {
    const wrap = this._tileWrap(this.font.glyphs.get(entry.gid), dpr, this._isBlankGid(entry.gid));
    if (!wrap) return null;

    const cp = entry.cps[0];
    const chars = entry.cps.map((c) => String.fromCodePoint(c));
    const label = chars.slice(0, 3).join('/') + (chars.length > 3 ? ` 等${chars.length}字` : '');
    return this._decorateTile(wrap, {
      cp,
      gid: entry.gid,
      shared: entry.cps.length,
      label,
      code: `U+${this._hex(cp)}${chars.length > 1 ? ` +${chars.length - 1}` : ''}`,
      title: (vcount) => `字形名：${this.glyphNames[entry.gid]}　对应 ${chars.length} 个字符${vcount > 1 ? `　该字共 ${vcount} 种写法` : ''}`
    });
  }

  /**
   * 两种格子共用的收尾：共用/写法角标、字符、码点、整块标题和点击行为。
   * 差别只在 label、code、title 的文案，由调用方给；title 拿到写法数自己拼。
   */
  _decorateTile(wrap, { cp, gid, shared, label, code, title }) {
    wrap.dataset.cp = cp;
    if (this.selected.has(cp)) wrap.classList.add('is-picked');
    if (this.selCp === cp) wrap.classList.add('is-sel');

    if (shared > 1) {
      const tag = document.createElement('div');
      tag.className = 'tile-tag';
      tag.textContent = `共用 ${shared}`;
      wrap.appendChild(tag);
    }

    const vcount = this.variantCount ? this.variantCount[gid] : 1;
    if (vcount > 1) {
      const vtag = document.createElement('div');
      vtag.className = 'tile-tag tile-tag-var';
      vtag.textContent = `${vcount} 写法`;
      wrap.appendChild(vtag);
    }

    const labelEl = document.createElement('div');
    labelEl.className = 'glyph-char';
    labelEl.textContent = label;

    const codeEl = document.createElement('div');
    codeEl.className = 'glyph-code';
    codeEl.textContent = code;

    wrap.appendChild(labelEl);
    wrap.appendChild(codeEl);
    wrap.title = title(vcount);

    wrap.addEventListener('click', () => {
      if (this.selectMode) {
        if (this._pickHandled) { this._pickHandled = false; return; }
        this._togglePick(cp, wrap);
        return;
      }
      this.selCp = cp;
      this.selIdx = this._indexOfCp(cp);
      this._paintSel();
      this.openDetail(cp);
    });
    return wrap;
  }

  /** 统一的外框 + canvas；blank 时交给 CSS 画虚线框和角标，canvas 不描红叉 */
  _tileWrap(glyph, dpr, blank) {
    const size = this.tileSize;
    const canvas = document.createElement('canvas');
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    const ctx = canvas.getContext('2d');
    if (!this._paintGlyph(glyph, ctx, size, dpr, blank)) return null;

    const wrap = document.createElement('div');
    wrap.className = 'glyph-item' + (blank ? ' is-blank' : '');
    wrap.appendChild(canvas);
    return wrap;
  }

  /** 把一个字形画进 canvas；notdef 画占位标记，空字形留空交给 CSS */
  _paintGlyph(glyph, ctx, size, dpr, blank) {
    ctx.save();
    ctx.scale(dpr, dpr);

    const isNotdef = !glyph || glyph.index === 0;
    const isEmpty = blank !== undefined ? blank : isNotdef;

    if (isNotdef) {
      ctx.strokeStyle = '#dfe3ec';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(12.5, 20.5, size - 25, 24);
      ctx.setLineDash([]);
      ctx.fillStyle = '#b9c0d0';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('notdef', size / 2, 36);
      ctx.restore();
      return true;
    }

    if (isEmpty) {
      // 空字形：格子底色与角标由 .is-blank 负责，这里不画任何东西
      ctx.restore();
      return true;
    }

    const fontSize = size * 0.594;
    const scale = fontSize / this.font.unitsPerEm;
    const advance = (glyph.advanceWidth || this.font.unitsPerEm) * scale;
    const x = Math.max(2, (size - advance) / 2);
    const y = (size + fontSize * 0.76) / 2;

    try {
      // 同一个字形会被反复画（滚动重绘、切视图、导出、形近字、详情），
      // 轮廓图元只和字形有关、和落笔位置无关，算一次就够，位置交给 ctx 变换
      const path = this._glyphPath(glyph);
      if (!path) throw new Error('glyph path');
      ctx.save();
      try {
        ctx.translate(x, y);
        ctx.scale(fontSize, fontSize);
        path.draw(ctx);
      } finally {
        ctx.restore();
      }
    } catch (err) {
      ctx.restore();
      return false;
    }

    ctx.restore();
    return true;
  }

  /** 单位字形轮廓（em 尺度、原点在基线左侧 0），带数量上限，换字体时整表作废 */
  _glyphPath(glyph) {
    let cache = this._pathCache;
    if (!cache) cache = this._pathCache = new Map();
    const key = glyph.index;
    let path = cache.get(key);
    if (path) return path;
    try {
      path = glyph.getPath(0, 0, 1);
    } catch (err) {
      return null;
    }
    path.fill = '#20242e';
    // 4 万个字形全缓存太占内存，画满一屏再多也够用了，满了直接清空重来
    if (cache.size > 4096) cache.clear();
    cache.set(key, path);
    return path;
  }

  }

  mergeMethods(GridMethods, FontViewer);
}
