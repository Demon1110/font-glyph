/**
 * 字体字形查看器
 * 基于 opentype.js 在浏览器本地解析 TTF / OTF / WOFF，不上传任何文件。
 */
class FontViewer {
  constructor(opts) {
    this.opts = opts;
    const byId = (k) => document.getElementById(opts[k]);

    this.dropZone = byId('dropZoneId');
    this.fileInput = byId('inputId');
    this.pickBtn = byId('pickBtnId');
    this.panel = byId('panelId');
    this.fontNameEl = byId('fontNameId');
    this.fontFileEl = byId('fontFileId');
    this.statsEl = byId('statsId');
    this.filtersEl = byId('filtersId');
    this.searchInput = byId('searchInputId');
    this.searchTip = byId('searchTipId');
    this.gridEl = byId('gridId');
    this.gridCountEl = byId('gridCountId');
    this.emptyState = byId('emptyStateId');
    this.exportBtn = byId('exportBtnId');
    this.resetBtn = byId('resetBtnId');
    this.copyLinkBtn = byId('copyLinkBtnId');
    this.toastEl = byId('toastId');

    this.font = null;
    this.fileName = '';
    this.fileSize = 0;
    this.allCodePoints = [];
    this.category = 'all';
    this.query = '';
    this.renderToken = 0;
    this._toastTimer = null;

    this.CATEGORIES = [
      { key: 'all', label: '全部' },
      { key: 'cjk', label: '汉字' },
      { key: 'latin', label: '字母数字' },
      { key: 'symbol', label: '符号' }
    ];

    this._bindEvents();
  }

  /* ================= 事件绑定 ================= */

  _bindEvents() {
    this.dropZone.addEventListener('click', () => this.fileInput.click());
    this.pickBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.fileInput.click();
    });
    this.fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) this.loadFile(file);
      e.target.value = ''; // 允许重复选中同一个文件
    });

    // 拖拽高亮
    ['dragenter', 'dragover'].forEach((type) => {
      this.dropZone.addEventListener(type, (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.dropZone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend'].forEach((type) => {
      this.dropZone.addEventListener(type, (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.dropZone.classList.remove('is-dragover');
      });
    });
    this.dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dropZone.classList.remove('is-dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) this.loadFile(file);
    });
    // 拖到页面其他位置时，阻止浏览器直接打开该文件
    ['dragover', 'drop'].forEach((type) => {
      window.addEventListener(type, (e) => {
        if (!this.dropZone.contains(e.target)) e.preventDefault();
      });
    });

    // 分类筛选
    this.filtersEl.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      this.category = chip.dataset.key;
      this._syncChips();
      this.renderGrid();
    });

    // 搜索 / 字符校验（防抖）
    let timer = null;
    this.searchInput.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        this.query = this.searchInput.value.trim();
        this._checkQuery();
        this.renderGrid();
      }, 180);
    });

    this.exportBtn.addEventListener('click', () => this.exportChars());
    this.resetBtn.addEventListener('click', () => this.reset());
    this.copyLinkBtn.addEventListener('click', () => this._copy(location.href, '页面链接已复制'));
  }

  /* ================= 加载字体 ================= */

  async loadFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!['ttf', 'otf', 'woff'].includes(ext)) {
      if (ext === 'woff2') {
        this.toast('woff2 需要 brotli 解码支持，暂未纳入，请提供 ttf / otf / woff', true);
      } else {
        this.toast(`不支持的文件类型：.${ext}`, true);
      }
      return;
    }

    this.toast('正在解析字体…');
    const buffer = await file.arrayBuffer();

    let font;
    try {
      font = opentype.parse(buffer);
    } catch (err) {
      this.toast(`解析失败：${err.message}`, true);
      return;
    }

    this.font = font;
    this.fileName = file.name;
    this.fileSize = file.size;
    this.allCodePoints = Object.keys(font.tables.cmap.glyphIndexMap || {})
      .map(Number)
      .sort((a, b) => a - b);

    if (!this.allCodePoints.length) {
      this.toast('该字体没有可用的字符映射（cmap 为空）', true);
      return;
    }

    this.category = 'all';
    this.query = '';
    this.searchInput.value = '';
    this.searchTip.hidden = true;

    this._renderFontInfo();
    this._renderFilters();
    this.panel.hidden = false;
    this.renderGrid();
    this.toast(`已加载：${this.allCodePoints.length} 个可显示字符`);
  }

  reset() {
    this.font = null;
    this.allCodePoints = [];
    this.panel.hidden = true;
    this.gridEl.innerHTML = '';
    this.searchInput.value = '';
    this.query = '';
    this.searchTip.hidden = true;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ================= 字体信息 ================= */

  _renderFontInfo() {
    const { names, unitsPerEm, glyphs } = this.font;
    const name =
      (names.fullName && (names.fullName.zh || names.fullName.en)) ||
      (names.fontFamily && (names.fontFamily.zh || names.fontFamily.en)) ||
      this.fileName;

    this.fontNameEl.textContent = name;
    this.fontNameEl.title = name;
    this.fontFileEl.textContent = `${this.fileName} · ${this._size(this.fileSize)}`;

    const cjk = this.allCodePoints.filter((cp) => this._isCJK(cp)).length;
    const stats = [
      { num: glyphs.length, label: '字形总数' },
      { num: this.allCodePoints.length, label: '可显示字符' },
      { num: cjk, label: '汉字' },
      { num: unitsPerEm, label: 'units / em' }
    ];
    this.statsEl.innerHTML = stats
      .map((s) => `<div class="stat"><div class="stat-num">${s.num}</div><div class="stat-label">${s.label}</div></div>`)
      .join('');
  }

  _renderFilters() {
    const counts = {
      all: this.allCodePoints.length,
      cjk: this.allCodePoints.filter((cp) => this._isCJK(cp)).length,
      latin: this.allCodePoints.filter((cp) => this._isLatin(cp)).length,
      symbol: this.allCodePoints.filter((cp) => this._isSymbol(cp)).length
    };
    this.filtersEl.innerHTML = this.CATEGORIES
      .map((c) => `<button class="chip" type="button" data-key="${c.key}">${c.label}<span class="cnt">${counts[c.key]}</span></button>`)
      .join('');
    this._syncChips();
  }

  _syncChips() {
    this.filtersEl.querySelectorAll('.chip').forEach((chip) => {
      chip.classList.toggle('is-active', chip.dataset.key === this.category);
    });
  }

  /* ================= 字符分类 ================= */

  _isCJK(cp) {
    return (
      (cp >= 0x3400 && cp <= 0x4dbf) || // 扩展 A
      (cp >= 0x4e00 && cp <= 0x9fff) || // 基本区
      (cp >= 0xf900 && cp <= 0xfaff) || // 兼容区
      (cp >= 0x20000 && cp <= 0x3ffff)   // 扩展 B 及以后
    );
  }

  _isLatin(cp) {
    return (
      (cp >= 0x20 && cp <= 0x24f) ||     // 基本拉丁 + 扩展
      (cp >= 0x1e00 && cp <= 0x1eff) ||  // 拉丁扩展附加
      (cp >= 0x2c60 && cp <= 0x2c7f) ||
      (cp >= 0xa720 && cp <= 0xa7ff) ||
      (cp >= 0xff01 && cp <= 0xff5e)     // 全角字母数字
    );
  }

  _isSymbol(cp) {
    return !this._isCJK(cp) && !this._isLatin(cp);
  }

  /* ================= 校验与筛选 ================= */

  _filteredCodePoints() {
    let list = this.allCodePoints;
    if (this.category !== 'all') {
      const test = { cjk: this._isCJK.bind(this), latin: this._isLatin.bind(this), symbol: this._isSymbol.bind(this) }[this.category];
      if (test) list = list.filter((cp) => test(cp));
    }

    if (this.query) {
      const cp = this._parseQuery(this.query);
      if (cp !== null) list = list.filter((c) => c === cp);
    }
    return list;
  }

  /** 解析搜索内容：能解析出单个码点时返回码点，否则返回 null */
  _parseQuery(q) {
    const hex = q.match(/^u\+([0-9a-f]{2,6})$|^0x([0-9a-f]{2,6})$|^([0-9a-f]{4,6})$/i);
    if (hex) {
      const cp = parseInt(hex[1] || hex[2] || hex[3], 16);
      if (cp > 0 && cp <= 0x10ffff) return cp;
    }
    const chars = Array.from(q);
    if (chars.length === 1) return chars[0].codePointAt(0);
    return null;
  }

  _checkQuery() {
    if (!this.query) {
      this.searchTip.hidden = true;
      return;
    }

    const cp = this._parseQuery(this.query);
    this.searchTip.hidden = false;

    if (cp === null) {
      this.searchTip.className = 'tip-line is-info';
      this.searchTip.innerHTML = '请输入单个字符，或 Unicode 码点（如 <span class="k">U+4E00</span>、<span class="k">0x4E00</span>）来校验。';
      return;
    }

    const supported = cp in (this.font.tables.cmap.glyphIndexMap || {});
    const hex = this._hex(cp);
    const text = cp > 0x20 && cp !== 0x7f ? ` 「${String.fromCodePoint(cp)}」` : '';

    if (supported) {
      this.searchTip.className = 'tip-line is-ok';
      this.searchTip.innerHTML = `✓ 该字体包含${text}，码点 <span class="k">U+${hex}</span>`;
    } else {
      this.searchTip.className = 'tip-line is-no';
      this.searchTip.innerHTML = `✕ 该字体未收录${text}，码点 <span class="k">U+${hex}</span> 不在 cmap 映射表中`;
    }
  }

  /* ================= 渲染 ================= */

  renderGrid() {
    const list = this._filteredCodePoints();
    this.gridCountEl.textContent = list.length;
    this.gridEl.innerHTML = '';
    this.emptyState.hidden = list.length > 0;

    const token = ++this.renderToken;
    const batch = 240;
    const dpr = window.devicePixelRatio || 1;
    let index = 0;

    const next = () => {
      if (token !== this.renderToken) return; // 已有更新的渲染任务，放弃本次
      const seg = list.slice(index, index + batch);
      const frag = document.createDocumentFragment();
      for (const cp of seg) {
        const item = this._createGlyphItem(cp, dpr);
        if (item) frag.appendChild(item);
      }
      this.gridEl.appendChild(frag);
      index += batch;
      if (index < list.length) requestAnimationFrame(next);
    };
    next();
  }

  _createGlyphItem(cp, dpr) {
    const char = String.fromCodePoint(cp);
    const glyph = this.font.charToGlyph(char);
    if (!glyph || glyph.index === 0) return null; // 映射到 .notdef 的无效项

    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const isBlank = char.trim() === '';
    if (isBlank) {
      // 空白字符没有可见轮廓，画一个占位标记，避免被当成缺字
      ctx.strokeStyle = '#dfe3ec';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(12.5, 20.5, size - 25, 24);
      ctx.setLineDash([]);
      ctx.fillStyle = '#b9c0d0';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('空白', size / 2, 36);
    } else {
      // 按字号缩放，字宽水平居中，基线按 em 框居中，保证不同字体视觉大小一致
      const fontSize = 38;
      const scale = fontSize / this.font.unitsPerEm;
      const advance = (glyph.advanceWidth || this.font.unitsPerEm) * scale;
      const x = Math.max(2, (size - advance) / 2);
      const y = (size + fontSize * 0.76) / 2;

      try {
        const path = glyph.getPath(x, y, fontSize);
        path.fill = '#20242e';
        path.draw(ctx);
      } catch (err) {
        return null;
      }
    }

    const wrap = document.createElement('div');
    wrap.className = 'glyph-item';
    wrap.title = `${char}　U+${this._hex(cp)}　点击复制`;

    const label = document.createElement('div');
    label.className = 'glyph-char';
    label.textContent = char;

    const code = document.createElement('div');
    code.className = 'glyph-code';
    code.textContent = 'U+' + this._hex(cp);

    wrap.appendChild(canvas);
    wrap.appendChild(label);
    wrap.appendChild(code);
    wrap.addEventListener('click', () => this._copy(char, `已复制「${char}」`));
    return wrap;
  }

  /* ================= 导出 ================= */

  exportChars() {
    if (!this.font) return;
    const list = this._filteredCodePoints();
    if (!list.length) {
      this.toast('当前没有可导出的字符', true);
      return;
    }

    const label = (this.CATEGORIES.find((c) => c.key === this.category) || {}).label || '字符';
    const head = [
      `字体：${this.fontNameEl.textContent}`,
      `文件：${this.fileName}`,
      `筛选：${label}${this.query ? ` · 搜索 ${this.query}` : ''}`,
      `数量：${list.length}`,
      `导出时间：${new Date().toLocaleString('zh-CN')}`,
      ''
    ].join('\n');

    // 逐行「字符 + 码点」，便于人工核对
    const body = list.map((cp) => `${String.fromCodePoint(cp)}\tU+${this._hex(cp)}`).join('\n');

    const blob = new Blob([head + body + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `字形清单-${label}-${list.length}字.txt`;
    a.click();
    URL.revokeObjectURL(url);

    this.toast(`已导出 ${list.length} 个字符`);
  }

  /* ================= 工具方法 ================= */

  _hex(cp) {
    return cp.toString(16).toUpperCase().padStart(4, '0');
  }

  _size(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }

  _copy(text, msg) {
    const done = () => this.toast(msg || '已复制');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(() => this._fallbackCopy(text, done));
    } else {
      this._fallbackCopy(text, done);
    }
  }

  _fallbackCopy(text, cb) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      cb();
    } catch (e) {
      this.toast('当前环境不支持自动复制，请手动选中', true);
    }
    document.body.removeChild(ta);
  }

  toast(msg, isError) {
    clearTimeout(this._toastTimer);
    this.toastEl.textContent = msg;
    this.toastEl.classList.toggle('is-error', !!isError);
    this.toastEl.classList.add('is-show');
    this._toastTimer = setTimeout(() => {
      this.toastEl.classList.remove('is-show');
    }, isError ? 3600 : 2000);
  }

  /** 供外部调用：校验单个字符是否被字体支持 */
  hasChar(ch) {
    if (!this.font) return false;
    return ch.codePointAt(0) in (this.font.tables.cmap.glyphIndexMap || {});
  }
}

window.FontViewer = FontViewer;
