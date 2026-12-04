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
    this.hideBlankBtn = byId('hideBlankId');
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
    this.modalScrollEl = this.modal.querySelector('.modal-scroll');
    this.detailGlyphBox = byId('detailGlyphBoxId');
    this.detailTitle = byId('detailTitleId');
    this.detailSub = byId('detailSubId');
    this.detailChars = byId('detailCharsId');
    this.variantGrid = byId('variantGridId');
    this.variantCount = byId('variantCountId');
    this.variantEmpty = byId('variantEmptyId');
    // 字典：按码点高字节分片，用到哪片拉哪片
    this.dictBoxEl = byId('dictBoxId');
    this.dictNoteEl = byId('dictNoteId');
    this.dictUrl = opts.dictUrl || './data/dict/';
    this.dictVer = opts.dictVer || '1';   // 数据重新生成时改这个版本号，顶掉旧缓存
    this._dictCache = new Map();        // 分片路径 -> 条目对象
    this._dictToken = 0;
    this.toastEl = byId('toastId');

    // 内置字体库
    this.libCard = byId('libCardId');
    this.libSelect = byId('libSelectId');
    this.libState = byId('libStateId');
    this.libHint = byId('libHintId');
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
    // 空字形判定：cmap 里有映射不等于真有笔画，不少字体用空白字形占位凑覆盖率
    this._blankCache = new Map();       // gid -> 是否空（true = 没有轮廓）
    this._scan = null;                  // 后台统计任务
    this._scanToken = 0;
    this.hideBlank = false;             // 是否隐藏空字形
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

    // 分块虚拟滚动：DOM 里同时存在的字格数量与字形总数无关
    // 块大小经实测比过 40 / 60 / 120：40 与 60 的帧耗时差异落在噪声内（p95 都在 20~26ms），
    // 120 因为单次挂载太重，p95 冲到 30~47ms。取 60：占位块比 40 少三分之一。
    this.CHUNK = 60;
    this._list = [];
    this._nodes = [];
    this._queue = [];
    this._pumpId = 0;
    this._nChunks = 0;
    this._chunkH = 0;
    this._chunkGap = 8;
    this._cols = 1;
    this._scrollRaf = 0;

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

    // 隐藏空字形
    this.hideBlankBtn.addEventListener('click', () => this._toggleHideBlank());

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

    // 网格滚动：只渲染可视区附近的块
    this.gridEl.addEventListener('scroll', () => {
      if (this._scrollRaf) return;
      this._scrollRaf = requestAnimationFrame(() => {
        this._scrollRaf = 0;
        this._syncWindow();
      });
    }, { passive: true });

    // 宽度变化（窗口缩放、竖屏切换）导致列数变了才重排，避免滚动条出现引起的抖动循环
    if (window.ResizeObserver) {
      let width = this.gridEl.clientWidth;
      this._ro = new ResizeObserver(() => {
        if (!this.font || !this._chunkH) { width = this.gridEl.clientWidth; return; }
        const cols = this._estimateCols();
        if (cols === this._cols) return;
        this._cols = cols;
        this.renderGrid(true);
      });
      this._ro.observe(this.gridEl);
      width = this.gridEl.clientWidth;
    }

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
    this.libSelect.disabled = true;
    if (this.libState) {
      this.libState.className = 'lib-state';
      this.libState.textContent = '加载中 0%';
    }
    this.toast(`正在加载「${entry.name}」 ${this._size(entry.size)}…`);

    try {
      const buffer = await this._fetchBuffer(entry.path, (ratio) => {
        if (this.libState) this.libState.textContent = `加载中 ${Math.round(ratio * 100)}%`;
      });
      this.activeFontPath = entry.path;
      const ok = this._applyFont(buffer, { fileName: entry.file, fileSize: entry.size, label: entry.name });
      if (ok) {
        if (this.libState) {
          this.libState.className = 'lib-state is-done';
          this.libState.textContent = `已加载 · ${this._size(entry.size)}`;
        }
        this._rememberFont(entry);
      } else if (this.libState) {
        this.libState.className = 'lib-state is-error';
        this.libState.textContent = '解析失败';
      }
    } catch (err) {
      this.toast(`字体下载失败：${err.message}`, true);
      if (this.libState) {
        this.libState.className = 'lib-state is-error';
        this.libState.textContent = '下载失败';
      }
    } finally {
      this._libLoading = false;
      this.libSelect.disabled = false;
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
    this._entriesCache = null;
    this._blankCache = new Map();
    this._scan = null;
    this.hideBlank = false;
    this._syncHideBlank();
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
    this._startBlankScan();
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

  /* ================= 空字形判定 =================
   * 很多中文字体（尤其中日老字库）cmap 里挂了几万个码点，但大部分指向没有轮廓的
   * 空白字形，纯粹为了“看起来覆盖了这么多字”。判空只能看轮廓，不能看映射。
   */

  /** 单个字形是否有笔画，带缓存 */
  _isBlankGid(gid) {
    const hit = this._blankCache.get(gid);
    if (hit !== undefined) return hit;

    let blank = true;
    const g = this.font && this.font.glyphs.get(gid);
    if (g && g.index !== 0) {
      try {
        const p = g.path && g.path.commands ? g.path : g.getPath(0, 0, this.font.unitsPerEm);
        blank = !p.commands || p.commands.length === 0;
      } catch (err) {
        blank = true;
      }
    }
    this._blankCache.set(gid, blank);
    return blank;
  }

  _isBlankEntry(e) {
    const gid = e.type === 'cp' ? this.cpToGid.get(e.cp) : e.gid;
    return gid === undefined ? true : this._isBlankGid(gid);
  }

  /**
   * 后台把全部字形过一遍，算「有字形 / 空占位」。
   * 大字体每个字形要取一次路径，全程同步会把主线程按住一秒，所以按时间片跑。
   */
  _startBlankScan() {
    const token = ++this._scanToken;
    const gids = Array.from(this.glyphToCodepoints.keys());
    const scan = { token, gids, i: 0, done: false, raf: 0 };
    this._scan = scan;

    // 先同步算一小批，让统计条不至于一上来全是省略号
    const head = Math.min(gids.length, 600);
    while (scan.i < head) this._isBlankGid(gids[scan.i++]);
    this._renderFontInfo();

    const step = (deadline) => {
      if (token !== this._scanToken) return;
      scan.raf = 0;
      const budget = deadline && deadline.timeRemaining ? deadline.timeRemaining() : 8;
      const start = performance.now();
      // 至少前进一格，避免 timeRemaining=0 时死循环
      do {
        this._isBlankGid(scan.gids[scan.i++]);
      } while (scan.i < scan.gids.length && performance.now() - start < Math.max(4, budget));

      if (scan.i < scan.gids.length) {
        scan.raf = this._idle(step);
      } else {
        scan.done = true;
        this._renderFontInfo();
      }
    };
    scan.raf = this._idle(step);
    return scan;
  }

  /** 空闲回调，没有 requestIdleCallback 就退化成 setTimeout */
  _idle(fn) {
    if (window.requestIdleCallback) return window.requestIdleCallback(fn, { timeout: 400 });
    return setTimeout(() => fn(null), 24);
  }

  /** 等统计跑完：点开关时补算剩余部分（只在用户赶在统计完成前点击时才会阻塞） */
  _finishBlankScan() {
    const scan = this._scan;
    if (!scan || scan.done) return;
    if (scan.raf) {
      if (window.cancelIdleCallback) window.cancelIdleCallback(scan.raf);
      else clearTimeout(scan.raf);
      scan.raf = 0;
    }
    while (scan.i < scan.gids.length) this._isBlankGid(scan.gids[scan.i++]);
    scan.done = true;
    this._renderFontInfo();
  }

  /** 有字形 / 空占位 / 有字形的汉字数；统计未完成时返回 null */
  _blankStats() {
    if (!this._scan || !this._scan.done) return null;
    let real = 0;
    let blank = 0;
    let cjk = 0;
    for (const cp of this.allCodePoints) {
      const gid = this.cpToGid.get(cp);
      if (gid === undefined || this._isBlankGid(gid)) blank++;
      else {
        real++;
        if (this._isCJK(cp)) cjk++;
      }
    }
    return { real, blank, cjk };
  }

  _toggleHideBlank() {
    const next = !this.hideBlank;
    if (next && this._scan && !this._scan.done) {
      this.toast('正在统计空字形，稍等一下…');
      this._finishBlankScan();
    }
    this.hideBlank = next;
    this._syncHideBlank();
    this.renderGrid();
  }

  _syncHideBlank() {
    this.hideBlankBtn.setAttribute('aria-pressed', this.hideBlank ? 'true' : 'false');
    this.hideBlankBtn.classList.toggle('is-active', this.hideBlank);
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
    this._entriesCache = null;
    this._blankCache = new Map();
    this._scan = null;
    this._scanToken++;
    this.hideBlank = false;
    this._syncHideBlank();
    this.fontLabel = '';
    this.allCodePoints = [];
    this.panel.hidden = true;
    this.gridEl.innerHTML = '';
    this._list = [];
    this._nodes = [];
    this._queue = [];
    this._nChunks = 0;
    this._chunkH = 0;    this.searchInput.value = '';
    this.query = '';
    this.searchTip.hidden = true;
    this.activeFontPath = '';
    this._forgetFont();
    this._syncLibActive();
    if (this.libState) {
      this.libState.className = 'lib-state';
      this.libState.textContent = '';
    }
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
      this._renderLibOptions();
      this.libSelect.addEventListener('change', () => {
        const entry = this.libData.fonts.find((f) => f.path === this.libSelect.value);
        if (entry) {
          this.loadBuiltin(entry);
        } else if (this.libState) {
          this.libState.className = 'lib-state';
          this.libState.textContent = '';
          this._forgetFont();
        }
      });
      this._restoreFont();
    } catch (err) {
      // 本地 file:// 打开时拿不到清单是正常现象，静默降级为「只用上传」
      this.libCard.hidden = true;
    }
  }

  /* ---------- 记住上次用的字体 ---------- */

  _rememberFont(entry) {
    if (!entry) return;
    try {
      localStorage.setItem('fontviewer:last-font', entry.file || entry.path);
    } catch (e) { /* 隐私模式禁用存储时忽略 */ }
  }

  _forgetFont() {
    try { localStorage.removeItem('fontviewer:last-font'); } catch (e) { /* ignore */ }
  }

  /**
   * 二次访问直接恢复上次那款字体，省掉「先展开下拉、再等下载」这一步。
   * 兼容两种历史值：文件名（旧写法）与完整 URL。
   */
  _restoreFont() {
    let saved = '';
    try { saved = localStorage.getItem('fontviewer:last-font') || ''; } catch (e) { return; }
    if (!saved || !this.libData) return;

    const entry = this.libData.fonts.find((f) => f.file === saved)
      || this.libData.fonts.find((f) => f.path === saved);
    if (!entry) return;

    this.libSelect.value = entry.path;
    this.loadBuiltin(entry);
  }

  /** 选项按书体分组（optgroup），整个字体库收进一个下拉框，不占版面 */
  _renderLibOptions() {
    if (!this.libSelect) return;
    const cats = (this.libData.categories || [])
      .map((c) => ({ ...c, fonts: this.libData.fonts.filter((f) => f.cat === c.key) }))
      .filter((c) => c.fonts.length);

    const groups = cats
      .map((c) => {
        const opts = c.fonts
          .map((f) => `<option value="${f.path}">${f.name} · ${f.chars.toLocaleString('en-US')} 字 · ${this._size(f.size)}</option>`)
          .join('');
        return `<optgroup label="${c.label}（${c.fonts.length}）">${opts}</optgroup>`;
      })
      .join('');

    this.libSelect.innerHTML = `<option value="">选择一款内置字体…</option>${groups}`;
    if (this.libHint) this.libHint.textContent = `${this.libData.fonts.length} 款书体 · 选中后才下载`;
  }

  _syncLibActive() {
    if (!this.libSelect) return;
    this.libSelect.value = this.activeFontPath || '';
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

    const bs = this._blankStats();
    const stats = [
      { num: glyphs.length, label: '字形总数', tip: '字体里的字形个数，含大量没有字符映射的备用字形' },
      { num: bs ? bs.real : '…', label: '有字形', tip: '既有字符映射、又有真实轮廓的码点数' },
      { num: bs ? bs.blank : '…', label: '空占位', tip: '有字符映射，但字形没有轮廓，渲染出来是空白' },
      { num: this.variantGroups.size, label: '写法组', tip: '按字形基名归并后的「同一个字」组数' },
      { num: bs ? bs.cjk : '…', label: '汉字', tip: '有真实字形的汉字数（不含空占位）' },
      { num: unitsPerEm, label: 'units / em', tip: '每 em 的设计单位数，即字形坐标系的基准' }
    ];
    this.statsEl.classList.toggle('is-pending', !bs);
    this.statsEl.innerHTML = stats
      .map((s) => `<div class="stat" title="${s.tip}"><div class="stat-num">${s.num}</div><div class="stat-label">${s.label}</div></div>`)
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
    // 上万条的排序不该每次筛选都重来一遍：按视图缓存，换字体时失效
    if (this._entriesCache && this._entriesCache.key === this.viewMode) return this._entriesCache.list;

    if (this.viewMode === 'glyph') {
      const list = [];
      for (const [gid, cps] of this.glyphToCodepoints.entries()) list.push({ type: 'gid', gid, cps });
      list.sort((a, b) => a.cps[0] - b.cps[0]);
      this._entriesCache = { key: 'glyph', list };
      return list;
    }
    const list = this.allCodePoints.map((cp) => ({ type: 'cp', cp }));
    this._entriesCache = { key: 'char', list };
    return list;
  }

  _filteredEntries() {
    let list = this._entries();
    if (this.hideBlank) {
      // 开关打开时一定已经统计完（_toggleHideBlank 里会补算）
      list = list.filter((e) => !this._isBlankEntry(e));
    }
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
   * 渲染网格。
   * 不再把所有字格一次性塞进 DOM：先渲染第一块量出块高，其余块用等高占位撑开滚动条，
   * 滚动到附近时才真正建节点，离开视野就回收。这样哪怕 4 万个字形，DOM 里也只有几百个。
   */
  renderGrid(keepScroll) {
    const list = this._filteredEntries();
    this._list = list;
    this.gridCountEl.textContent = list.length;
    this.gridTitleEl.textContent = this.viewMode === 'glyph' ? '字形列表' : '字符列表';
    this.gridHintEl.textContent =
      (this.hideBlank ? '已隐藏空字形 · ' : '') +
      (this.viewMode === 'glyph' ? '点击查看该字形对应的全部字符' : '点击查看写法与共用字符');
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
    const wrap = this._tileWrap(this.font.glyphs.get(entry.gid), dpr, this._isBlankGid(entry.gid));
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
    document.body.style.overflow = 'hidden';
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

  closeDetail() {
    this.modal.hidden = true;
    this.currentDetailCp = null;
    this._dictToken++;
    document.body.style.overflow = '';
  }

  /* ================= 字典释义 =================
   * 字典按码点高字节切成 256 字一片（data/dict/60.json = U+6000~U+60FF），
   * 查一个字只拉一片，几十 KB，之后同片直接走内存。
   */

  _dictShard(cp) {
    const hi = (cp >> 8).toString(16).padStart(2, '0');
    const hit = this._dictCache.get(hi);
    if (hit) return hit;

    const p = fetch(`${this.dictUrl}${hi}.json?v=${this.dictVer}`, { cache: 'force-cache' })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    this._dictCache.set(hi, p);   // 存 Promise：同一个片并发查也只发一次请求
    return p;
  }

  /** 繁简/异体别名表，只在遇到没收录的字时才拉一次 */
  _dictAlias() {
    if (!this._aliasPromise) {
      this._aliasPromise = fetch(`${this.dictUrl}alias.json?v=${this.dictVer}`, { cache: 'force-cache' })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);
    }
    return this._aliasPromise;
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

    const chips = [];
    if (e.p) chips.push(['拼音', e.p]);
    if (e.r) chips.push(['部首', e.r]);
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
