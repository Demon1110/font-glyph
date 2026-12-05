/**
 * 查看器：详情弹窗与字典释义
 * 单字的全部写法变体、共用轮廓的其他字，以及《新华字典》的词条。
 *
 * 方法里一律通过 this 访问实例状态；装到 FontViewer.prototype 上之后和核心类没有区别。
 */

import { mergeMethods } from './mixin.js';

export function installDetail(FontViewer) {
  class DetailMethods {
  /* ================= 详情弹窗 ================= */

  _variantGroupOf(gid) {
    return this.variantGroups.get(this._baseName(this.glyphNames[gid] || '')) || [gid];
  }

  openDetail(cp) {
    const gid = this.cpToGid.get(cp);
    if (gid === undefined) return;

    this.currentDetailCp = cp;
    this.selCp = cp;
    if (this.selIdx < 0 || this._cpOfEntry(this._list[this.selIdx]) !== cp) {
      this.selIdx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
    }
    this._syncUrl(cp);
    this._lastDictEntry = null;
    this.detailGlyphBox.innerHTML = '';
    this.detailChars.innerHTML = '';
    this.variantGrid.innerHTML = '';
    if (this.modalScrollEl) this.modalScrollEl.scrollTop = 0;

    this._paintMain(gid, cp);

    const shared = this.glyphToCodepoints.get(gid) || [cp];
    const group = this._variantGroupOf(gid);

    this.detailTitle.textContent = shared.length > 1
      ? shared.slice(0, 6).map((c) => String.fromCodePoint(c)).join(' / ')
      : `「${String.fromCodePoint(cp)}」`;

    this.detailSub.textContent = `U+${this._hex(cp)} · 字形名 ${this.glyphNames[gid]} · 共 ${group.length} 种写法`;

    this._renderDict(cp);

    // 共用同一轮廓的字符
    shared.forEach((c) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'char-chip' + (c === cp ? ' is-current' : '');
      chip.innerHTML = `<span>${String.fromCodePoint(c)}</span><span class="cp">U+${this._hex(c)}</span>`;
      if (c === cp) {
        chip.disabled = true;
      } else {
        chip.addEventListener('click', () => this.openDetail(c));
      }
      this.detailChars.appendChild(chip);
    });

    // 写法变体
    this.variantCount.textContent = group.length > 1 ? `${group.length} 种` : '1 种';
    this.variantEmpty.hidden = group.length > 1;

    const dpr = this._dpr();
    // 变体多的时候要分几帧画完。切字/连按方向键时上一次的追加链还在排队，
    // 每开一次详情就换一个 token，旧链发现 token 变了直接停手，免得把上一个字的变体塞进新列表
    const token = (this._variantToken = (this._variantToken || 0) + 1);
    let idx = 0;
    const BATCH = 60;
    const draw = () => {
      if (token !== this._variantToken) return;
      const seg = group.slice(idx, idx + BATCH);
      const frag = document.createDocumentFragment();
      for (const g of seg) {
        const item = document.createElement('div');
        item.className = 'variant-item' + (g === gid ? ' is-current' : '');
        item.title = this.glyphNames[g];

        const size = 62;
        const canvas = document.createElement('canvas');
        canvas.width = size * dpr;
        canvas.height = size * dpr;
        canvas.style.width = size + 'px';
        canvas.style.height = size + 'px';
        this._paintGlyph(this.font.glyphs.get(g), canvas.getContext('2d'), size, dpr, this._isBlankGid(g));

        const badge = document.createElement('div');
        badge.className = 'vb';
        badge.textContent = this._variantLabel(this.glyphNames[g]) + (g === gid ? ' · 当前' : '');

        item.appendChild(canvas);
        item.appendChild(badge);
        item.addEventListener('click', () => this._previewVariant(g, cp, item));
        frag.appendChild(item);
      }
      this.variantGrid.appendChild(frag);
      idx += BATCH;
      if (idx < group.length) requestAnimationFrame(draw);
    };
    draw();

    this.modal.hidden = false;
    // 笔顺演示挂在详情弹窗里：按钮和弹窗都只在第一次打开时装配一次
    this._strokeBindButton(document.getElementById('strokeBtn'));
    // 内联层级，保证即使外部 CSS 被缓存成旧版本（没有 #detailModal 规则），
    // 详情也不会被「形近字」弹窗盖住（两者同为 .modal，DOM 里详情在前）
    this.modal.style.zIndex = '120';
    this._syncBodyScroll();
  }

  _paintMain(gid, cp) {
    this.detailGlyphBox.innerHTML = '';
    this.detailGlyphBox.style.position = 'relative';

    const dpr = this._dpr();
    const big = document.createElement('canvas');
    big.width = 96 * dpr;
    big.height = 96 * dpr;
    big.style.width = '96px';
    big.style.height = '96px';
    const blank = this._isBlankGid(gid);
    this.detailGlyphBox.classList.toggle('is-blank', blank);
    this._paintGlyph(this.font.glyphs.get(gid), big.getContext('2d'), 96, dpr, blank);

    const tag = document.createElement('div');
    tag.className = 'preview-tag';
    tag.textContent = this._variantLabel(this.glyphNames[gid]) + (blank ? ' · 空字形' : '');
    tag.style.cssText = 'position:absolute;right:6px;bottom:4px;font-size:10px;font-family:ui-monospace,monospace;color:#8b94a6;background:#f2f4f8;padding:1px 5px;border-radius:5px';

    this.detailGlyphBox.appendChild(big);
    this.detailGlyphBox.appendChild(tag);
    this.detailGlyphBox.title = `点击复制「${String.fromCodePoint(cp)}」`;
    this.detailGlyphBox.onclick = () => this._copy(String.fromCodePoint(cp), `已复制「${String.fromCodePoint(cp)}」`);
  }

  /** 点击某个写法，把它放大到左侧预览 */
  _previewVariant(gid, cp, item) {
    this.variantGrid.querySelectorAll('.variant-item').forEach((el) => el.classList.remove('is-current'));
    item.classList.add('is-current');

    this._paintMain(gid, cp);
    this.detailSub.title = `正在预览：${this.glyphNames[gid]}`;
  }

  /** 只要还有任何弹窗开着，页面就别跟着滚 */
  _syncBodyScroll() {
    const open = (this.modal && !this.modal.hidden)
      || (this.similarModal && !this.similarModal.hidden)
      || (this.localFontModal && !this.localFontModal.hidden);
    document.body.style.overflow = open ? 'hidden' : '';
  }

  closeDetail() {
    this.modal.hidden = true;
    this.currentDetailCp = null;
    this._lastDictEntry = null;
    this._dictToken++;
    this._syncBodyScroll();
    this._syncUrl(null);
  }

  /* ================= 字典释义 =================
   * 分片拉取与别名解析在 core/dict.js，查看器和字帖共用同一份缓存逻辑。
   */

  _dictShard(cp) {
    return this.dictStore.shard(cp);
  }

  _dictAlias() {
    return this.dictStore.alias();
  }

  async _renderDict(cp) {
    const token = ++this._dictToken;
    const ch = String.fromCodePoint(cp);
    this.dictNoteEl.textContent = '';
    this.dictBoxEl.innerHTML = '<div class="dict-hint">正在查字典…</div>';

    const key = cp.toString(16).toUpperCase().padStart(4, '0');
    const shard = await this._dictShard(cp);
    if (token !== this._dictToken) return;   // 已经切到别的字了

    let e = shard && shard[key];
    let via = '';

    // 《新华字典》按简体收字，繁体字形常常只能通过别名找回正字的释义
    if (!e) {
      const alias = await this._dictAlias();
      if (token !== this._dictToken) return;
      const target = alias && alias[key];
      if (target) {
        const tcp = parseInt(target, 16);
        const tshard = await this._dictShard(tcp);
        if (token !== this._dictToken) return;
        e = tshard && tshard[target];
        if (e) via = String.fromCodePoint(tcp);
      }
    }

    if (!e) {
      this.dictBoxEl.innerHTML = `<div class="dict-hint">字典里没有收录「${this._escape(ch)}」${
        cp > 0x9fa5 ? '，这个字在《新华字典》收字范围之外（扩展区生僻字常见如此）' : ''
      }。</div>`;
      this.dictNoteEl.textContent = '数据源 chinese-xinhua';
      return;
    }

    this._lastDictEntry = e;
    const chips = [];
    if (e.p) chips.push(['拼音', e.p]);    if (e.r) chips.push(['部首', e.r]);
    if (e.s) chips.push(['笔画', e.s]);
    if (e.o) chips.push(['繁体', e.o]);
    if (via) chips.push(['释义取自', via]);

    const paras = (e.e || '')
      .split('\n\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => `<p>${this._escape(s)}</p>`)
      .join('');

    this.dictBoxEl.innerHTML = `
      <div class="dict-meta">${chips
        .map(([k, v]) => `<span class="dict-chip"><i>${k}</i>${this._escape(String(v))}</span>`)
        .join('')}</div>
      <div class="dict-text is-clamped">${paras || '<p>（暂无释义）</p>'}</div>
      <button class="dict-more" type="button" hidden>展开全文</button>`;
    this.dictNoteEl.textContent = '数据源 chinese-xinhua（MIT）';

    // 默认折叠：先按折叠态量一次，超出高度才给「展开全文」
    const text = this.dictBoxEl.querySelector('.dict-text');
    const btn = this.dictBoxEl.querySelector('.dict-more');
    if (text.scrollHeight > text.clientHeight + 4) {
      btn.hidden = false;
      btn.addEventListener('click', () => {
        const open = !text.classList.toggle('is-clamped');
        btn.textContent = open ? '收起' : '展开全文';
      });
    } else {
      text.classList.remove('is-clamped');
    }
  }

  _escape(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  }

  mergeMethods(DetailMethods, FontViewer);
}
