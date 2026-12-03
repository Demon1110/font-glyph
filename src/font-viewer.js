/**
 * 字体字形查看器
 * 基于 opentype.js 在浏览器本地解析 TTF / OTF / WOFF，不上传任何文件。
 *
 * 两种视图：
 *   char  —— 按字符列出（cmap 里能打出来的字）
 *   glyph —— 按字形轮廓去重列出（多个字共用同一轮廓时合并成一格）
 * 点击任意一项打开详情：查看该字的全部写法变体，以及共用同一字形的其他字符。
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
    this.viewSwitch = byId('viewSwitchId');
    this.filtersEl = byId('filtersId');
    this.searchInput = byId('searchInputId');
    this.searchTip = byId('searchTipId');
    this.gridEl = byId('gridId');
    this.gridTitleEl = byId('gridTitleId');
    this.gridCountEl = byId('gridCountId');
    this.gridHintEl = byId('gridHintId');
    this.zoomInBtn = byId('zoomInBtnId');
    this.zoomOutBtn = byId('zoomOutBtnId');
    this.emptyState = byId('emptyStateId');
    this.exportBtn = byId('exportBtnId');
    this.resetBtn = byId('resetBtnId');
    this.copyLinkBtn = byId('copyLinkBtnId');
    this.modal = byId('modalId');
    this.modalClose = byId('modalCloseId');
    this.detailGlyphBox = byId('detailGlyphBoxId');
    this.detailTitle = byId('detailTitleId');
    this.detailSub = byId('detailSubId');
    this.detailChars = byId('detailCharsId');
    this.variantGrid = byId('variantGridId');
    this.variantCount = byId('variantCountId');
    this.variantEmpty = byId('variantEmptyId');
    this.toastEl = byId('toastId');

    // 内置字体库
    this.libCard = byId('libCardId');
    this.libCatsEl = byId('libCatsId');
    this.libListEl = byId('libListId');
    this.libCountEl = byId('libCountId');
    this.libUrl = opts.libUrl || './fonts/fonts.json';

    this.font = null;
    this.fontLabel = '';
    this.fileName = '';
    this.fileSize = 0;
    this.libData = null;
    this.libCat = 'all';
    this.activeFontPath = '';
    this._libLoading = false;
    this.allCodePoints = [];            // 全部可显示码点
    this.glyphNames = [];               // 字形索引 -> 字形名
    this.variantGroups = new Map();     // 基名 -> 字形索引数组（同一字的多种写法）
    this.glyphToCodepoints = new Map(); // 字形索引 -> 码点数组（共用轮廓时长度 > 1）
    this.cpToGid = new Map();           // 码点 -> 字形索引
    this.category = 'all';
    this.query = '';
    this.viewMode = 'char';
    this.currentDetailCp = null;
    this.tileSize = 64;
    this.TILE_MIN = 40;
    this.TILE_MAX = 120;
    this.TILE_STEP = 8;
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
      e.target.value = '';
    });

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
    ['dragover', 'drop'].forEach((type) => {
      window.addEventListener(type, (e) => {
        if (!this.dropZone.contains(e.target)) e.preventDefault();
      });
    });

    // 视图切换
    this.viewSwitch.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg');
      if (!btn) return;
      this.setView(btn.dataset.view);
    });

    // 分类筛选
    this.filtersEl.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      this.category = chip.dataset.key;
      this._syncChips();
      this.renderGrid();
    });

    // 搜索 / 字符校验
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

    // 字形大小调节
    this.zoomInBtn.addEventListener('click', () => this.setTileSize(this.tileSize + this.TILE_STEP));
    this.zoomOutBtn.addEventListener('click', () => this.setTileSize(this.tileSize - this.TILE_STEP));

    // 详情弹窗
    this.modalClose.addEventListener('click', () => this.closeDetail());
    const backdrop = this.modal.querySelector('[data-close]');
    if (backdrop) backdrop.addEventListener('click', () => this.closeDetail());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeDetail();
    });

    this._initLibrary();
  }

  /* ================= 加载字体 ================= */

  async loadFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!this._checkExt(ext)) return;

    this.toast('正在解析字体…');
    const buffer = await file.arrayBuffer();
    this.activeFontPath = '';
    this._syncLibActive();
    this._applyFont(buffer, { fileName: file.name, fileSize: file.size, label: '' });
  }

  /** 读取内置字体：只有用户点了某一款，才会去下载对应的字体文件 */
  async loadBuiltin(entry) {
    if (this._libLoading) {
      this.toast('正在加载另一款字体，请稍候');
      return;
    }
    if (this.activeFontPath === entry.path && this.font) {
      this.toast(`「${entry.name}」已经加载`);
      return;
    }

    const ext = (entry.file.split('.').pop() || '').toLowerCase();
    if (!this._checkExt(ext)) return;

    this._libLoading = true;
    const el = this.libListEl.querySelector(`[data-path="${CSS.escape(entry.path)}"]`);
    if (el) {
      el.classList.add('is-loading');
      el.style.setProperty('--p', '0%');
    }
    this.toast(`正在加载「${entry.name}」 ${this._size(entry.size)}…`);

    try {
      const buffer = await this._fetchBuffer(entry.path, (ratio) => {
        if (el) el.style.setProperty('--p', `${Math.round(ratio * 100)}%`);
      });
      this.activeFontPath = entry.path;
      this._applyFont(buffer, { fileName: entry.file, fileSize: entry.size, label: entry.name });
      this.panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      this.toast(`字体下载失败：${err.message}`, true);
    } finally {
      this._libLoading = false;
      if (el) {
        el.classList.remove('is-loading');
        el.style.removeProperty('--p');
      }
      this._syncLibActive();
    }
  }

  _checkExt(ext) {
    if (['ttf', 'otf', 'woff'].includes(ext)) return true;
    if (ext === 'woff2') {
      this.toast('woff2 需要 brotli 解码支持，暂未纳入，请提供 ttf / otf / woff', true);
    } else {
      this.toast(`不支持的文件类型：.${ext}`, true);
    }
    return false;
  }

  /** 把已读入的字节流解析成字体并刷新整个界面 */
  _applyFont(buffer, meta) {
    let font;
    try {
      font = opentype.parse(buffer);
    } catch (err) {
      this.toast(`解析失败：${err.message}`, true);
      return false;
    }

    this.font = font;
    this.fontLabel = meta.label || '';
    this.fileName = meta.fileName;
    this.fileSize = meta.fileSize;
    this.allCodePoints = Object.keys(font.tables.cmap.glyphIndexMap || {})
      .map(Number)
      .sort((a, b) => a - b);

    if (!this.allCodePoints.length) {
      this.font = null;
      this.toast('该字体没有可用的字符映射（cmap 为空）', true);
      return false;
    }

    this._buildIndexes();

    this.category = 'all';
    this.query = '';
    this.searchInput.value = '';
    this.searchTip.hidden = true;
    this.setView('char', true);

    this._renderFontInfo();
    this._renderFilters();
    this.panel.hidden = false;
    this.renderGrid();
    this.toast(`${meta.label ? `已加载「${meta.label}」：` : '已加载：'}${this.allCodePoints.length} 个字符 / ${font.glyphs.length} 个字形`);
    return true;
  }

  /** 建立字形名、变体分组、字形与码点的双向索引 */
  _buildIndexes() {
    const glyphs = this.font.glyphs;
    const n = glyphs.length;

    this.glyphNames = new Array(n);
    this.variantGroups = new Map();
    this.glyphToCodepoints = new Map();
    this.cpToGid = new Map();

    for (let i = 0; i < n; i++) {
      const g = glyphs.get(i);
      const name = g.name || `gid${i}`;
      this.glyphNames[i] = name;
      const base = this._baseName(name);
      let arr = this.variantGroups.get(base);
      if (!arr) {
        arr = [];
        this.variantGroups.set(base, arr);
      }
      arr.push(i);
    }

    const cmap = this.font.tables.cmap.glyphIndexMap || {};
    for (const key in cmap) {
      const cp = Number(key);
      const gid = cmap[key];
      this.cpToGid.set(cp, gid);
      let arr = this.glyphToCodepoints.get(gid);
      if (!arr) {
        arr = [];
        this.glyphToCodepoints.set(gid, arr);
      }
      arr.push(cp);
    }
    for (const arr of this.glyphToCodepoints.values()) arr.sort((a, b) => a - b);
  }

  /** 去掉变体后缀，得到「同一字」的基名：uni4E00.v06 -> uni4E00 */
  _baseName(name) {
    let base = name;
    for (let i = 0; i < 3; i++) {
      const next = base.replace(/\.(v\d+|alt\d*|var\d*|sc|tc|ss\d+)$/i, '');
      if (next === base) break;
      base = next;
    }
    return base;
  }

  /** 变体后缀标签，用于在详情里区分不同写法 */
  _variantLabel(name) {
    const m = name.match(/\.(v\d+|alt\d*|var\d*|sc|tc|ss\d+)$/i);
    return m ? m[1].toUpperCase() : '基准';
  }

  reset() {
    this.font = null;
    this.fontLabel = '';
    this.allCodePoints = [];
    this.panel.hidden = true;
    this.gridEl.innerHTML = '';
    this.searchInput.value = '';
    this.query = '';
    this.searchTip.hidden = true;
    this.activeFontPath = '';
    this._syncLibActive();
    this.closeDetail();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ================= 内置字体库 ================= */

  /** 只取一份很小的清单（几 KB），字体文件本身等点击后才下载 */
  async _initLibrary() {
    if (!this.libCard) return;
    try {
      const res = await fetch(this.libUrl, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !Array.isArray(data.fonts) || !data.fonts.length) throw new Error('清单为空');
      this.libData = data;
      this.libCard.hidden = false;
      if (this.libCountEl) this.libCountEl.textContent = data.fonts.length;
      this._renderLibCats();
      this._renderLibList();
    } catch (err) {
      // 本地 file:// 打开时拿不到清单是正常现象，静默降级为「只用上传」
      this.libCard.hidden = true;
    }
  }

  _libCategories() {
    const cats = ((this.libData && this.libData.categories) || []).filter((c) =>
      this.libData.fonts.some((f) => f.cat === c.key)
    );
    const total = this.libData ? this.libData.fonts.length : 0;
    return [{ key: 'all', label: '全部', count: total }].concat(
      cats.map((c) => ({
        key: c.key,
        label: c.label,
        count: this.libData.fonts.filter((f) => f.cat === c.key).length
      }))
    );
  }

  _renderLibCats() {
    if (!this.libCatsEl) return;
    this.libCatsEl.innerHTML = this._libCategories()
      .map((c) => `<button class="chip${c.key === this.libCat ? ' is-active' : ''}" type="button" data-key="${c.key}">${c.label}<span class="cnt">${c.count}</span></button>`)
      .join('');
    this.libCatsEl.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        this.libCat = chip.dataset.key;
        this.libCatsEl.querySelectorAll('.chip').forEach((el) => el.classList.toggle('is-active', el === chip));
        this._renderLibList();
      });
    });
  }

  _libFonts() {
    if (!this.libData) return [];
    return this.libCat === 'all'
      ? this.libData.fonts
      : this.libData.fonts.filter((f) => f.cat === this.libCat);
  }

  _renderLibList() {
    if (!this.libListEl) return;
    const list = this._libFonts();
    const catLabel = (key) => {
      const c = this._libCategories().find((x) => x.key === key);
      return c ? c.label : '';
    };

    const frag = document.createDocumentFragment();
    list.forEach((f) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'lib-item';
      item.dataset.path = f.path;
      item.title = `${f.name}　${f.file}`;
      item.innerHTML = `
        <span class="lib-name">${f.name}</span>
        <span class="lib-meta">${catLabel(f.cat)} · ${f.chars.toLocaleString('en-US')} 字 · ${this._size(f.size)}</span>
        <span class="lib-flag">已加载</span>
        <i class="lib-bar"></i>`;
      item.addEventListener('click', () => this.loadBuiltin(f));
      frag.appendChild(item);
    });
    this.libListEl.innerHTML = '';
    this.libListEl.appendChild(frag);
    this._syncLibActive();
  }

  _syncLibActive() {
    if (!this.libListEl) return;
    this.libListEl.querySelectorAll('.lib-item').forEach((el) => {
      el.classList.toggle('is-active', !!this.activeFontPath && el.dataset.path === this.activeFontPath);
    });
  }

  /** 带进度地取字体文件；不支持流式响应时退化为普通 arrayBuffer */
  async _fetchBuffer(path, onProgress) {
    const url = new URL(path, location.href).href;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || !total || !onProgress) {
      return res.arrayBuffer();
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      onProgress(Math.min(1, received / total));
    }
    const out = new Uint8Array(received);
    let offset = 0;
    chunks.forEach((c) => {
      out.set(c, offset);
      offset += c.length;
    });
    return out.buffer;
  }

  setView(mode, silent) {
    if (!['char', 'glyph'].includes(mode)) return;
    this.viewMode = mode;
    this.viewSwitch.querySelectorAll('.seg').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === mode);
    });
    if (!silent) {
      this._renderFilters();
      this.renderGrid();
    }
  }

  /* ================= 字体信息 ================= */

  _renderFontInfo() {
    const { names, unitsPerEm, glyphs } = this.font;
    const embedded =
      (names.fullName && (names.fullName.zh || names.fullName.en)) ||
      (names.fontFamily && (names.fontFamily.zh || names.fontFamily.en)) ||
      '';
    const name = this.fontLabel || embedded || this.fileName;

    this.fontNameEl.textContent = name;
    this.fontNameEl.title = name;
    this.fontFileEl.textContent = `${this.fileName} · ${this._size(this.fileSize)}`;

    const cjk = this.allCodePoints.filter((cp) => this._isCJK(cp)).length;
    const stats = [
      { num: glyphs.length, label: '字形总数' },
      { num: this.allCodePoints.length, label: '可显示字符' },
      { num: this.variantGroups.size, label: '写法组' },
      { num: cjk, label: '汉字' },
      { num: unitsPerEm, label: 'units / em' }
    ];
    this.statsEl.innerHTML = stats
      .map((s) => `<div class="stat"><div class="stat-num">${s.num}</div><div class="stat-label">${s.label}</div></div>`)
      .join('');
  }

  _renderFilters() {
    this.filtersEl.innerHTML = this.CATEGORIES
      .map((c) => `<button class="chip" type="button" data-key="${c.key}">${c.label}<span class="cnt">${this._countFor(c.key)}</span></button>`)
      .join('');
    this._syncChips();
  }

  _syncChips() {
    this.filtersEl.querySelectorAll('.chip').forEach((chip) => {
      chip.classList.toggle('is-active', chip.dataset.key === this.category);
    });
  }

  /** 各分类在当前视图下的数量 */
  _countFor(category) {
    if (category === 'all') {
      return this.viewMode === 'glyph' ? this.glyphToCodepoints.size : this.allCodePoints.length;
    }
    const test = this._testOf(category);
    if (this.viewMode === 'glyph') {
      let n = 0;
      for (const cps of this.glyphToCodepoints.values()) {
        if (test(cps[0])) n++;
      }
      return n;
    }
    return this.allCodePoints.filter((cp) => test(cp)).length;
  }

  _testOf(category) {
    return {
      cjk: this._isCJK.bind(this),
      latin: this._isLatin.bind(this),
      symbol: this._isSymbol.bind(this)
    }[category] || (() => true);
  }

  /* ================= 字符分类 ================= */

  _isCJK(cp) {
    return (
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x20000 && cp <= 0x3ffff)
    );
  }

  _isLatin(cp) {
    return (
      (cp >= 0x20 && cp <= 0x24f) ||
      (cp >= 0x1e00 && cp <= 0x1eff) ||
      (cp >= 0x2c60 && cp <= 0x2c7f) ||
      (cp >= 0xa720 && cp <= 0xa7ff) ||
      (cp >= 0xff01 && cp <= 0xff5e)
    );
  }

  _isSymbol(cp) {
    return !this._isCJK(cp) && !this._isLatin(cp);
  }

  /* ================= 校验与筛选 ================= */

  /**
   * 解析搜索内容，返回码点数组：
   *   - 单个字符 "天" -> [U+5929]
   *   - 多个字符 "天地人" / "天 地 人" / "天,地" -> 每个字符一个码点
   *   - 码点 "U+4E00"、"0x4E00"、"4E00" -> 对应码点
   *   - 混合 "天 U+5730" -> 两种都支持
   */
  _parseTokens(q) {
    const tokens = q.split(/[\s,，、;；]+/).filter(Boolean);
    const result = [];
    const push = (cp) => {
      if (cp > 0 && cp <= 0x10ffff && !result.includes(cp)) result.push(cp);
    };

    tokens.forEach((token) => {
      const hex = token.match(/^u\+([0-9a-f]{2,6})$|^0x([0-9a-f]{2,6})$|^([0-9a-f]{4,6})$/i);
      if (hex) {
        push(parseInt(hex[1] || hex[2] || hex[3], 16));
        return;
      }
      Array.from(token).forEach((ch) => push(ch.codePointAt(0)));
    });
    return result;
  }

  _checkQuery() {
    if (!this.query) {
      this.searchTip.hidden = true;
      return;
    }

    const tokens = this._parseTokens(this.query);
    this.searchTip.hidden = false;

    if (!tokens.length) {
      this.searchTip.className = 'tip-line is-info';
      this.searchTip.innerHTML = '请输入字符或 Unicode 码点，例如 <span class="k">天</span>、<span class="k">天地人</span>、<span class="k">U+4E00</span>。';
      return;
    }

    const found = [];
    const missing = [];
    tokens.forEach((cp) => (this.cpToGid.has(cp) ? found : missing).push(cp));

    const str = (cp) => (cp > 0x20 && cp !== 0x7f ? String.fromCodePoint(cp) : `U+${this._hex(cp)}`);

    if (tokens.length === 1) {
      const cp = tokens[0];
      if (found.length) {
        const gid = this.cpToGid.get(cp);
        const groupSize = this._variantGroupOf(gid).length;
        const shared = this.glyphToCodepoints.get(gid) || [cp];
        const others = shared.filter((c) => c !== cp).map(str).join('、');
        this.searchTip.className = 'tip-line is-ok';
        this.searchTip.innerHTML = `✓ 已收录${cp > 0x20 && cp !== 0x7f ? ` 「${str(cp)}」` : ''}，码点 <span class="k">U+${this._hex(cp)}</span>，共 <span class="k">${groupSize}</span> 种写法${others ? `，与 ${others} 共用轮廓` : ''}`;
      } else {
        this.searchTip.className = 'tip-line is-no';
        this.searchTip.innerHTML = `✕ 未收录${cp > 0x20 && cp !== 0x7f ? ` 「${str(cp)}」` : ''}，码点 <span class="k">U+${this._hex(cp)}</span> 不在 cmap 映射表中`;
      }
      return;
    }

    // 多个字符：能匹配的照常展示，不匹配的单独提示
    if (!missing.length) {
      this.searchTip.className = 'tip-line is-ok';
      this.searchTip.innerHTML = `✓ 共查询 ${tokens.length} 个字符，<span class="k">全部已收录</span>，下方已筛出对应字格。`;
    } else if (!found.length) {
      this.searchTip.className = 'tip-line is-no';
      this.searchTip.innerHTML = `✕ 查询的 ${tokens.length} 个字符<span class="k">都未收录</span>：${missing.map(str).join('、')}`;
    } else {
      this.searchTip.className = 'tip-line is-info';
      this.searchTip.innerHTML = `查到 <span class="k">${found.length}</span> 个已收录字符，另有 <span class="k">${missing.length}</span> 个未收录：${missing.map(str).join('、')}`;
    }
  }

  /* ================= 列表 ================= */

  _entries() {
    if (this.viewMode === 'glyph') {
      const list = [];
      for (const [gid, cps] of this.glyphToCodepoints.entries()) list.push({ type: 'gid', gid, cps });
      list.sort((a, b) => a.cps[0] - b.cps[0]);
      return list;
    }
    return this.allCodePoints.map((cp) => ({ type: 'cp', cp }));
  }

  _filteredEntries() {
    let list = this._entries();
    if (this.category !== 'all') {
      const test = this._testOf(this.category);
      list = list.filter((e) => test(e.type === 'cp' ? e.cp : e.cps[0]));
    }
    if (this.query) {
      const tokens = this._parseTokens(this.query);
      if (tokens.length) {
        list = list.filter((e) =>
          e.type === 'cp' ? tokens.includes(e.cp) : e.cps.some((cp) => tokens.includes(cp))
        );
      }
    }
    return list;
  }

  _filteredCodePoints() {
    return this._filteredEntries().flatMap((e) => (e.type === 'cp' ? [e.cp] : e.cps));
  }

  /* ================= 渲染网格 ================= */

  /** 调整字形格大小：重设排版变量并按新尺寸重绘 */
  setTileSize(size) {
    const next = Math.min(this.TILE_MAX, Math.max(this.TILE_MIN, size));
    if (next === this.tileSize) return;
    this.tileSize = next;
    this.applyTileMetrics();
    if (this.font) this.renderGrid();
  }

  applyTileMetrics() {
    const size = this.tileSize;
    this.gridEl.style.setProperty('--tile-min', `${size + 14}px`);
    this.gridEl.style.setProperty('--tile-font', `${Math.max(10, Math.round(size * 0.19))}px`);
    this.gridEl.classList.toggle('is-compact', size < 60);
    this.gridEl.querySelectorAll('.glyph-item').forEach((el) => {
      el.style.padding = `${Math.round(size * 0.13)}px 4px ${Math.round(size * 0.11)}px`;
    });
    this.zoomOutBtn.disabled = size <= this.TILE_MIN;
    this.zoomInBtn.disabled = size >= this.TILE_MAX;
  }

  renderGrid() {
    const list = this._filteredEntries();
    this.gridCountEl.textContent = list.length;
    this.gridTitleEl.textContent = this.viewMode === 'glyph' ? '字形列表' : '字符列表';
    this.gridHintEl.textContent = this.viewMode === 'glyph' ? '点击查看该字形对应的全部字符' : '点击查看写法与共用字符';
    this.gridEl.innerHTML = '';
    this.emptyState.hidden = list.length > 0;
    this.applyTileMetrics();

    const token = ++this.renderToken;
    const batch = this.viewMode === 'glyph' ? 120 : 240;
    const dpr = window.devicePixelRatio || 1;
    let index = 0;

    const next = () => {
      if (token !== this.renderToken) return;
      const seg = list.slice(index, index + batch);
      const frag = document.createDocumentFragment();
      for (const e of seg) {
        const item = e.type === 'cp' ? this._createCharTile(e.cp, dpr) : this._createGlyphTile(e, dpr);
        if (item) frag.appendChild(item);
      }
      this.gridEl.appendChild(frag);
      index += batch;
      if (index < list.length) requestAnimationFrame(next);
    };
    next();
  }

  _createCharTile(cp, dpr) {
    const gid = this.cpToGid.get(cp);
    if (gid === undefined) return null;

    const wrap = this._tileWrap(this.font.glyphs.get(gid), dpr);
    if (!wrap) return null;

    const shared = (this.glyphToCodepoints.get(gid) || []).length;
    if (shared > 1) {
      const tag = document.createElement('div');
      tag.className = 'tile-tag';
      tag.textContent = `共用 ${shared}`;
      wrap.appendChild(tag);
    }

    const label = document.createElement('div');
    label.className = 'glyph-char';
    label.textContent = String.fromCodePoint(cp);

    const code = document.createElement('div');
    code.className = 'glyph-code';
    code.textContent = 'U+' + this._hex(cp);

    wrap.appendChild(label);
    wrap.appendChild(code);
    wrap.title = `${String.fromCodePoint(cp)}　U+${this._hex(cp)}　点击查看写法`;
    wrap.addEventListener('click', () => this.openDetail(cp));
    return wrap;
  }

  _createGlyphTile(entry, dpr) {
    const wrap = this._tileWrap(this.font.glyphs.get(entry.gid), dpr);
    if (!wrap) return null;

    const chars = entry.cps.map((cp) => String.fromCodePoint(cp));
    const shown = chars.slice(0, 3).join('/');
    const rest = chars.length > 3 ? ` 等${chars.length}字` : '';

    const label = document.createElement('div');
    label.className = 'glyph-char';
    label.textContent = shown + rest;

    const code = document.createElement('div');
    code.className = 'glyph-code';
    code.textContent = `U+${this._hex(entry.cps[0])}${chars.length > 1 ? ` +${chars.length - 1}` : ''}`;

    wrap.appendChild(label);
    wrap.appendChild(code);
    wrap.title = `字形名：${this.glyphNames[entry.gid]}　对应 ${chars.length} 个字符`;
    wrap.addEventListener('click', () => this.openDetail(entry.cps[0]));
    return wrap;
  }

  /** 统一的外框 + canvas */
  _tileWrap(glyph, dpr) {
    const size = this.tileSize;
    const canvas = document.createElement('canvas');
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    const ctx = canvas.getContext('2d');
    if (!this._paintGlyph(glyph, ctx, size, dpr)) return null;

    const wrap = document.createElement('div');
    wrap.className = 'glyph-item';
    wrap.style.padding = `${Math.round(size * 0.13)}px 4px ${Math.round(size * 0.11)}px`;
    wrap.appendChild(canvas);
    return wrap;
  }

  /** 把一个字形画进 canvas；空白 / notdef 画占位框 */
  _paintGlyph(glyph, ctx, size, dpr) {
    ctx.save();
    ctx.scale(dpr, dpr);

    const isNotdef = !glyph || glyph.index === 0;
    const isEmpty = !isNotdef && glyph.path && glyph.path.commands && glyph.path.commands.length === 0;

    if (isNotdef || isEmpty) {
      ctx.strokeStyle = '#dfe3ec';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(12.5, 20.5, size - 25, 24);
      ctx.setLineDash([]);
      ctx.fillStyle = '#b9c0d0';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(isNotdef ? 'notdef' : '空白', size / 2, 36);
      ctx.restore();
      return true;
    }

    const fontSize = size * 0.594;
    const scale = fontSize / this.font.unitsPerEm;
    const advance = (glyph.advanceWidth || this.font.unitsPerEm) * scale;
    const x = Math.max(2, (size - advance) / 2);
    const y = (size + fontSize * 0.76) / 2;

    try {
      const path = glyph.getPath(x, y, fontSize);
      path.fill = '#20242e';
      path.draw(ctx);
    } catch (err) {
      ctx.restore();
      return false;
    }

    ctx.restore();
    return true;
  }

  /* ================= 详情弹窗 ================= */

  _variantGroupOf(gid) {
    return this.variantGroups.get(this._baseName(this.glyphNames[gid] || '')) || [gid];
  }

  openDetail(cp) {
    const gid = this.cpToGid.get(cp);
    if (gid === undefined) return;

    this.currentDetailCp = cp;
    this.detailGlyphBox.innerHTML = '';
    this.detailChars.innerHTML = '';
    this.variantGrid.innerHTML = '';

    this._paintMain(gid, cp);

    const shared = this.glyphToCodepoints.get(gid) || [cp];
    const group = this._variantGroupOf(gid);

    this.detailTitle.textContent = shared.length > 1
      ? shared.slice(0, 6).map((c) => String.fromCodePoint(c)).join(' / ')
      : `「${String.fromCodePoint(cp)}」`;

    this.detailSub.textContent = `U+${this._hex(cp)} · 字形名 ${this.glyphNames[gid]} · 共 ${group.length} 种写法`;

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

    const dpr = window.devicePixelRatio || 1;
    let idx = 0;
    const BATCH = 60;
    const draw = () => {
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
        this._paintGlyph(this.font.glyphs.get(g), canvas.getContext('2d'), size, dpr);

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
    document.body.style.overflow = 'hidden';
  }

  _paintMain(gid, cp) {
    this.detailGlyphBox.innerHTML = '';
    this.detailGlyphBox.style.position = 'relative';

    const dpr = window.devicePixelRatio || 1;
    const big = document.createElement('canvas');
    big.width = 96 * dpr;
    big.height = 96 * dpr;
    big.style.width = '96px';
    big.style.height = '96px';
    this._paintGlyph(this.font.glyphs.get(gid), big.getContext('2d'), 96, dpr);

    const tag = document.createElement('div');
    tag.className = 'preview-tag';
    tag.textContent = this._variantLabel(this.glyphNames[gid]);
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

  closeDetail() {
    this.modal.hidden = true;
    this.currentDetailCp = null;
    document.body.style.overflow = '';
  }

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
    a.click();
    URL.revokeObjectURL(url);
    this.toast(`已导出 ${total} 个字符`);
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
    return this.cpToGid.has(ch.codePointAt(0));
  }
}

window.FontViewer = FontViewer;
