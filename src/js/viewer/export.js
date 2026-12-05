/**
 * 查看器：导出 SVG / 子集字体
 * 把选中的码点导出成 SVG 或只含这些字的 TTF。
 *
 * 方法里一律通过 this 访问实例状态；装到 FontViewer.prototype 上之后和核心类没有区别。
 */

import { mergeMethods } from './mixin.js';

export function installExport(FontViewer) {
  class ExportMethods {
  /* ================= 导出 ================= */

  exportChars() {
    if (!this.font) return;
    const entries = this._filteredEntries();
    if (!entries.length) {
      this.toast('当前没有可导出的字符', true);
      return;
    }

    const label = (this.CATEGORIES.find((c) => c.key === this.category) || {}).label || '字符';
    const total = entries.reduce((n, e) => n + (e.type === 'cp' ? 1 : e.cps.length), 0);

    const head = [
      `字体：${this.fontNameEl.textContent}`,
      `文件：${this.fileName}`,
      `视图：${this.viewMode === 'glyph' ? '按字形' : '按字符'}`,
      `筛选：${label}${this.query ? ` · 搜索 ${this.query}` : ''}`,
      `数量：${total}`,
      `导出时间：${new Date().toLocaleString('zh-CN')}`,
      ''
    ].join('\n');

    let body;
    if (this.viewMode === 'glyph') {
      // 一行一个轮廓，后面列出共用该轮廓的全部字符
      body = entries
        .map((e) => {
          const chars = e.cps.map((cp) => String.fromCodePoint(cp)).join(' ');
          const codes = e.cps.map((cp) => `U+${this._hex(cp)}`).join(' ');
          return `#${this.glyphNames[e.gid]}\t[${chars}]\t${codes}`;
        })
        .join('\n');
    } else {
      body = entries
        .map((e) => `${String.fromCodePoint(e.cp)}\tU+${this._hex(e.cp)}\t${this.glyphNames[this.cpToGid.get(e.cp)] || ''}`)
        .join('\n');
    }

    const blob = new Blob([head + body + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `字形清单-${this.viewMode === 'glyph' ? '按字形' : label}-${total}.txt`;
    // 挂进文档再点：Safari / Firefox 对游离的 <a> 不一定认；
    // blob URL 也要等下载真的开始再撤，立刻 revoke 会存成空文件
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    this.toast(`已导出 ${total} 个字符`);
  }

  /* ================= 选择导出 ================= */

  /** 网格上的按住滑动多选：落点那格当前是空就一路刷上，已勾就一路擦掉 */
  _bindPickDrag() {
    const grid = this.gridEl;
    const tileAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      return el && el.closest ? el.closest('.glyph-item') : null;
    };

    grid.addEventListener('pointerdown', (e) => {
      if (!this.selectMode || e.button !== 0) return;
      const tile = e.target.closest && e.target.closest('.glyph-item');
      if (!tile || !tile.dataset.cp) return;
      const cp = Number(tile.dataset.cp);
      if (!Number.isFinite(cp)) return;
      e.preventDefault();
      this._drag = { want: !this.selected.has(cp), lastCp: cp };
      this._pickHandled = true;             // 后续的 click 不再重复切换
      this._applyPick(cp, this._drag.want, tile);
    });

    window.addEventListener('pointermove', (e) => {
      const d = this._drag;
      if (!d) return;
      // 拖到网格上下边缘时自动滚，长距离连选不用来回松手
      const box = grid.getBoundingClientRect();
      if (e.clientY < box.top + 40) grid.scrollTop -= 18;
      else if (e.clientY > box.bottom - 40) grid.scrollTop += 18;
      const tile = tileAt(e.clientX, e.clientY);
      if (!tile || !tile.dataset.cp) return;
      const cp = Number(tile.dataset.cp);
      if (!Number.isFinite(cp) || cp === d.lastCp) return;
      d.lastCp = cp;
      this._applyPick(cp, d.want, tile);
    });

    const end = () => {
      this._drag = null;
      // click 紧跟 pointerup 触发，等它消费完这面旗子再复原，避免误吞下一次点击
      setTimeout(() => { this._pickHandled = false; }, 0);
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  _setSelectMode(on) {
    this.selectMode = !!on;
    this.selectModeBtn.classList.toggle('is-active', this.selectMode);
    this.selectModeBtn.setAttribute('aria-pressed', this.selectMode ? 'true' : 'false');
    this.selectBar.hidden = !this.selectMode;
    if (this.gridEl) this.gridEl.classList.toggle('is-pick-mode', this.selectMode);
    // 退出选择模式就清空，避免下次进来还挂着一堆看不见的旧勾选
    if (!this.selectMode && this.selected.size) {
      this.selected.clear();
      this._refreshPicked();
    }
    this._updateSelBar();
    if (this.selectMode) {
      this.toast('选择模式：点一下勾选，按住拖动可连续多选；选完导出 SVG / 字体子集 / 字帖');
    }
  }

  _applyPick(cp, want, tile) {
    if (want) this.selected.set(cp, true);
    else this.selected.delete(cp);
    if (tile) tile.classList.toggle('is-picked', want);
    this._updateSelBar();
  }

  _togglePick(cp, tile) {
    this._applyPick(cp, !this.selected.has(cp), tile);
  }

  _refreshPicked() {
    if (!this.gridEl) return;
    this.gridEl.querySelectorAll('.glyph-item').forEach((el) => {
      const cp = Number(el.dataset.cp);
      el.classList.toggle('is-picked', this.selected.has(cp));
    });
  }

  _updateSelBar() {
    if (!this.selectCountEl) return;
    const n = this.selected.size;
    this.selectCountEl.textContent = n;
    const empty = n === 0;
    [this.exportSvgBtn, this.exportFontBtn, this.sheetSelBtn].forEach((btn) => {
      if (btn) btn.disabled = empty;
    });
  }

  _selectedCps() {
    return [...this.selected.keys()].filter((cp) => this.cpToGid.has(cp));
  }

  /** 导出成一张矢量 SVG：多字自动排成方阵，每个字形是一段可编辑的 path */
  _exportSvg() {
    const cps = this._selectedCps();
    if (!cps.length) {
      this.toast('先勾几个字再导出', true);
      return;
    }
    const upm = this.font.unitsPerEm || 1000;
    const cell = 1000;
    const cols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(cps.length))));
    const rows = Math.ceil(cps.length / cols);
    const parts = [];

    cps.forEach((cp, i) => {
      const glyph = this.font.glyphs.get(this.cpToGid.get(cp));
      let path;
      try { path = glyph.getPath(0, 0, upm); } catch (e) { return; }
      const bb = path.getBoundingBox();
      const w = Math.max(1, bb.x2 - bb.x1);
      const h = Math.max(1, bb.y2 - bb.y1);
      const s = (cell * 0.74) / Math.max(w, h);
      const cx = (i % cols + 0.5) * cell;
      const cy = (Math.floor(i / cols) + 0.5) * cell;
      // opentype 的 getPath 已经是屏幕坐标（y 向下），和 canvas 一致，不能再翻 y
      const tx = cx - (s * (bb.x1 + bb.x2)) / 2;
      const ty = cy - (s * (bb.y1 + bb.y2)) / 2;
      const ch = this._escape(String.fromCodePoint(cp));
      parts.push(
        `<g id="U${this._hex(cp)}"><title>${ch} U+${this._hex(cp)}</title>` +
        `<path d="${path.toPathData(2)}" transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(5)})"/></g>`
      );
    });

    const W = cols * cell;
    const H = rows * cell;
    const svg =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
      `<rect width="${W}" height="${H}" fill="#ffffff"/>` +
      `<g fill="#1b1f27" fill-rule="nonzero">${parts.join('')}</g></svg>`;

    this._download(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
      `字形-${this._safeName(this.fontNameEl.textContent)}-${cps.length}字.svg`
    );
    this.toast(`已导出 SVG：${cps.length} 个字形，${cols}×${rows} 排布`);
  }

  /** 把这几个字重新打包成一个小字体（TrueType 轮廓，几十 KB 而不是十几 MB） */
  _exportFont() {
    const cps = this._selectedCps();
    if (!cps.length) {
      this.toast('先勾几个字再导出', true);
      return;
    }
    if (typeof opentype === 'undefined' || typeof opentype.Font !== 'function') {
      this.toast('当前 opentype.js 版本不支持写出字体，可先用导出 SVG', true);
      return;
    }
    this.toast('正在生成字体子集…');
    setTimeout(() => {
      try {
        const upm = this.font.unitsPerEm || 1000;
        const list = [];
        for (const cp of cps) {
          const src = this.font.glyphs.get(this.cpToGid.get(cp));
          // 注意：要用 src.path（字体单位、y 向上），不能用 getPath()——后者是屏幕坐标，
          // 直接写进 glyf 会上下翻转并且整体沉到基线以下
          const path = src.path ? this._toQuadratic(src.path) : new opentype.Path();
          list.push({ cp, adv: Math.round(src.advanceWidth || upm), path });
        }
        const family = `${this.fontNameEl.textContent || '字体'} 子集`;
        const buf = this._buildTtf({
          upm,
          ascender: Math.round(this.font.ascender || upm * 0.88),
          descender: Math.round(this.font.descender || -upm * 0.12),
          family,
          glyphs: list
        });
        this._download(
          new Blob([buf], { type: 'font/ttf' }),
          `${this._safeName(family)}-${cps.length}字.ttf`
        );
        this.toast(`已导出字体子集：${cps.length} 字 / ${this._size(buf.byteLength)}`);
      } catch (err) {
        this.toast(`字体子集生成失败：${err.message}`, true);
      }
    }, 20);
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

  mergeMethods(ExportMethods, FontViewer);
}
