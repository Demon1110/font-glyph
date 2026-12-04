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
    this.tipsWrap = byId('tipsWrapId');
    this.tipsBtn = byId('tipsBtnId');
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
    this._lastDictEntry = null;         // 当前字的字典条目，分享图要用
    this.toastEl = byId('toastId');

    // 拼音反查
    this.pinyinPanel = byId('pinyinPanelId');
    this.pinyinHead = byId('pinyinHeadId');
    this.pinyinChars = byId('pinyinCharsId');
    this._pinyinPromise = undefined;    // 拼音索引只拉一次
    this.pinyinCps = null;              // 拼音模式下要过滤的码点集合
    this._cjkCpCount = 0;

    // 选择导出 / 形近字 / 字帖 / 分享图
    this.selectModeBtn = byId('selectModeBtnId');
    this.selectBar = byId('selectBarId');
    this.selectCountEl = byId('selectCountId');
    this.exportSvgBtn = byId('exportSvgBtnId');
    this.exportFontBtn = byId('exportFontBtnId');
    this.clearSelBtn = byId('clearSelBtnId');
    this.exitSelBtn = byId('exitSelBtnId');
    this.similarBtn = byId('similarBtnId');
    this.similarModal = byId('similarModalId');
    this.similarClose = byId('similarCloseId');
    this.similarList = byId('similarListId');
    this.similarSub = byId('similarSubId');
    this.worksheetBtn = byId('worksheetBtnId');
    this.sheetSelBtn = byId('sheetSelBtnId');
    this.sheetOneBtn = byId('sheetOneBtnId');
    this.shareCardBtn = byId('shareCardBtnId');
    this.selectMode = false;
    this.selected = new Map();          // 勾选的码点，插入顺序即导出顺序
    this._simRunning = false;
    this._hashCache = new Map();

    // 深链：?font=…&char=…&view=glyph
    this._linkFont = null;
    this._linkChar = null;
    this._linkView = null;
    this.selIdx = -1;                   // 键盘当前落在列表里的第几项

    // 内置字体库
    this.libCard = byId('libCardId');
    this.libSelect = byId('libSelectId');
    this.libState = byId('libStateId');
    this.libHint = byId('libHintId');
    this.libUrl = opts.libUrl || './fonts/fonts.json';
    // 本机字体（Local Font Access API）
    this.localFontBtn = byId('localFontBtnId');
    this.localFontModal = byId('localFontModalId');
    this.localFontClose = byId('localFontCloseId');
    this.localFontList = byId('localFontListId');
    this.localFontSub = byId('localFontSubId');
    this.localFontSearch = byId('localFontSearchId');
    this.localFontSearchWrap = byId('localFontSearchWrapId');
    this.localFontFilters = byId('localFontFiltersId');
    this._localFonts = null;            // 浏览器允许后缓存的字体清单，再次打开不再重复授权
    this._localFontMap = new Map();     // postscriptName -> 字体条目
    this._localFilter = 'all';          // all / cn / en
    this._localResolving = false;
    this._localRowRefs = new Map();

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
    // 使用提示：桌面靠悬停，触摸 / 键盘靠点击切换，Esc 或点外面收起
    if (this.tipsBtn && this.tipsWrap) {
      this.tipsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = this.tipsWrap.classList.toggle('is-open');
        this.tipsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      document.addEventListener('click', (e) => {
        if (!this.tipsWrap.classList.contains('is-open')) return;
        if (!this.tipsWrap.contains(e.target)) {
          this.tipsWrap.classList.remove('is-open');
          this.tipsBtn.setAttribute('aria-expanded', 'false');
        }
      });
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !this.tipsWrap.classList.contains('is-open')) return;
        this.tipsWrap.classList.remove('is-open');
        this.tipsBtn.setAttribute('aria-expanded', 'false');
        this.tipsBtn.focus();
      });
    }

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
    this.copyLinkBtn.addEventListener('click', () => {
      const ch = this.currentDetailCp;
      const local = !this.activeFontPath && this.font;
      let msg = ch !== null ? `链接已复制（含「${String.fromCodePoint(ch)}」）` : '页面链接已复制';
      if (local) msg += '，字体是本机字体，不会随链接分享';
      this._copy(location.href, msg);
    });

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

    // 键盘：方向键选字、Enter 看详情、/ 搜索、弹窗里左右翻字
    document.addEventListener('keydown', (e) => this._onKeydown(e));

    // 工具区
    this.selectModeBtn.addEventListener('click', () => this._setSelectMode(!this.selectMode));
    this.exitSelBtn.addEventListener('click', () => this._setSelectMode(false));
    this.clearSelBtn.addEventListener('click', () => {
      this.selected.clear();
      this._refreshPicked();
      this._updateSelBar();
    });
    this.exportSvgBtn.addEventListener('click', () => this._exportSvg());
    this.exportFontBtn.addEventListener('click', () => this._exportFont());

    // 选择模式：按住鼠标滑过多选。第一格的状态决定是「刷选」还是「擦除」
    if (this.gridEl) this._bindPickDrag();

    // 本机字体
    if (this.localFontBtn) this.localFontBtn.addEventListener('click', () => this._openLocalFonts());
    if (this.localFontClose) this.localFontClose.addEventListener('click', () => { this.localFontModal.hidden = true; });
    if (this.localFontModal) {
      const lfBack = this.localFontModal.querySelector('[data-close-local]');
      if (lfBack) lfBack.addEventListener('click', () => { this.localFontModal.hidden = true; });
      this.localFontList.addEventListener('click', (e) => {
        const btn = e.target.closest('.local-item');
        if (btn) this._useLocalFont(btn.dataset.ps);
      });
    }
    if (this.localFontSearch) {
      this.localFontSearch.addEventListener('input', () => this._renderLocalFonts());
    }
    if (this.localFontFilters) {
      this.localFontFilters.addEventListener('click', (e) => {
        const btn = e.target.closest('.lf-chip');
        if (!btn) return;
        this._localFilter = btn.dataset.f;
        this.localFontFilters.querySelectorAll('.lf-chip').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        this._renderLocalFonts();
      });
    }
    this.worksheetBtn.addEventListener('click', () => this._openWorksheet([...this.selected.keys()]));
    this.sheetSelBtn.addEventListener('click', () => this._openWorksheet([...this.selected.keys()]));
    this.sheetOneBtn.addEventListener('click', () => {
      this._openWorksheet(this.currentDetailCp !== null ? [this.currentDetailCp] : []);
    });
    this.shareCardBtn.addEventListener('click', () => this._shareCard());
    this.similarBtn.addEventListener('click', () => this._detectSimilar());
    this.similarClose.addEventListener('click', () => { this.similarModal.hidden = true; });
    const simBack = this.similarModal.querySelector('[data-close-similar]');
    if (simBack) simBack.addEventListener('click', () => { this.similarModal.hidden = true; });

    this._parseLink();
    this._initLibrary();
  }

  /* ================= 键盘操作 ================= */

  _onKeydown(e) {
    if (e.key === 'Escape') {
      if (this.localFontModal && !this.localFontModal.hidden) { this.localFontModal.hidden = true; return; }
      if (this.similarModal && !this.similarModal.hidden) { this.similarModal.hidden = true; return; }
      if (!this.modal.hidden) this.closeDetail();
      return;
    }

    const typing = (() => {
      const el = document.activeElement;
      return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
    })();

    // 弹窗打开：左右键沿列表翻上一个 / 下一个字（比关掉重开快得多）
    if (!this.modal.hidden) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        this._stepDetail(e.key === 'ArrowRight' ? 1 : -1);
      }
      return;
    }
    if (this.similarModal && !this.similarModal.hidden) return;
    if (typing) return;

    if (e.key === '/') {
      e.preventDefault();
      this.searchInput.focus();
      this.searchInput.select();
      return;
    }
    if (!this.font || this.panel.hidden) return;

    const cols = this._cols || 1;
    switch (e.key) {
      case 'ArrowLeft': e.preventDefault(); this._moveSel(-1); break;
      case 'ArrowRight': e.preventDefault(); this._moveSel(1); break;
      case 'ArrowUp': e.preventDefault(); this._moveSel(-cols); break;
      case 'ArrowDown': e.preventDefault(); this._moveSel(cols); break;
      case 'Home': e.preventDefault(); this._selectIndex(0); break;
      case 'End': e.preventDefault(); this._selectIndex(this._list.length - 1); break;
      case 'Enter':
        if (this.selIdx >= 0) { e.preventDefault(); this.openDetail(this._cpOfEntry(this._list[this.selIdx])); }
        break;
      default: break;
    }
  }

  _cpOfEntry(entry) {
    if (!entry) return null;
    return entry.type === 'cp' ? entry.cp : entry.cps[0];
  }

  _moveSel(delta) {
    if (!this._list.length) return;
    const from = this.selIdx < 0 ? (delta > 0 ? -1 : this._list.length) : this.selIdx;
    this._selectIndex(Math.min(this._list.length - 1, Math.max(0, from + delta)));
  }

  /** 把键盘焦点落到列表第 idx 项：确保那一块已挂载，滚进视野并描圈 */
  _selectIndex(idx) {
    const entry = this._list[idx];
    if (!entry) return;
    this.selIdx = idx;
    const cp = this._cpOfEntry(entry);
    this.selCp = cp;

    const ci = Math.floor(idx / this.CHUNK);
    const node = this._nodes[ci];
    if (node && node.classList.contains('is-placeholder') && this._chunkH) this._mountChunk(ci);
    const chunk = this._nodes[ci];
    const tile = chunk && chunk.querySelector(`.glyph-item[data-cp="${cp}"]`);
    if (tile) this._scrollTileIntoView(tile);
    this._paintSel();
  }

  _scrollTileIntoView(tile) {
    const gr = this.gridEl.getBoundingClientRect();
    const tr = tile.getBoundingClientRect();
    const outside = tr.top < gr.top + 8 || tr.bottom > gr.bottom - 8;
    if (!outside) return;
    this.gridEl.scrollTop += tr.top - gr.top - (this.gridEl.clientHeight - tr.height) / 2;
  }

  _paintSel() {
    this.gridEl.querySelectorAll('.glyph-item.is-sel').forEach((el) => el.classList.remove('is-sel'));
    if (this.selCp === null) return;
    const tile = this.gridEl.querySelector(`.glyph-item[data-cp="${this.selCp}"]`);
    if (tile) tile.classList.add('is-sel');
  }

  /** 弹窗里的上下一个字：顺着当前列表走，越界就停住 */
  _stepDetail(dir) {
    if (!this._list.length) return;
    const cp = this.currentDetailCp;
    let idx = this.selIdx;
    if (idx < 0 || this._cpOfEntry(this._list[idx]) !== cp) {
      idx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
    }
    if (idx < 0) return;
    const next = idx + dir;
    if (next < 0 || next >= this._list.length) return;
    this._selectIndex(next);
    this.openDetail(this._cpOfEntry(this._list[next]));
  }

  /* ================= 加载字体 ================= */

  async loadFile(file, opts = {}) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!this._checkExt(ext)) return;

    this.toast('正在解析字体…');
    let buffer = await file.arrayBuffer();

    // .ttc / .otc 是字体集合，opentype.js 不认 ttcf 签名，先拆出单个字面
    const ttc = this._unwrapTtc(buffer, opts.family || file.name);
    if (ttc) {
      buffer = ttc.buffer;
      const label = ttc.name ? `「${ttc.name}」` : '';
      this.toast(`TTC 字体集合：取第 ${ttc.index + 1}/${ttc.total} 个字面${label}`);
    }

    this.activeFontPath = '';
    this._syncLibActive();
    this._applyFont(buffer, { fileName: file.name, fileSize: file.size, label: '' });
  }

  /** 读内存里某个字面的中英文名，给 TTC 挑字面用 */
  _faceNameFromBuffer(dv, base) {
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
  _unwrapTtc(buffer, hint = '') {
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
      const nm = this._faceNameFromBuffer(dv, base);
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

  /* ================= 本机已安装字体 =================
   * 走 Local Font Access API（Chrome / Edge 103+）拿系统字体清单，
   * 选中的那一款读成 Blob，交给同一套解析流程——不上传、不落盘。
   * Safari / Firefox 还没实现这个 API，只能提示改用拖拽或选择文件。
   */

  async _openLocalFonts() {
    if (!this.localFontModal) return;
    this.localFontModal.hidden = false;
    this.localFontSearch.value = '';

    if (typeof window.queryLocalFonts !== 'function') {
      this.localFontSearchWrap.hidden = true;
      this.localFontSub.textContent = '当前浏览器不支持读取本机字体';
      this.localFontList.innerHTML =
        '<div class="sec-empty">本机字体枚举依赖 Local Font Access API，目前 Chrome / Edge 103+ 支持，' +
        'Safari、Firefox 尚未实现。可以把字体文件直接拖进页面，效果完全一样。</div>';
      return;
    }

    if (this._localFonts) {
      this.localFontSearchWrap.hidden = false;
      this._renderLocalFonts();
      this._resolveLocalNames();
      return;
    }

    this.localFontSearchWrap.hidden = true;
    this.localFontSub.textContent = '等待浏览器授权…';
    this.localFontList.innerHTML =
      '<div class="sec-empty">首次读取会弹出一次授权提示，允许后开始枚举。字体清单只留在本机内存，不会上传。</div>';

    try {
      const list = await window.queryLocalFonts();
      this._localFonts = list.slice().sort((a, b) =>
        (a.family || '').localeCompare(b.family || '', 'zh-Hans-CN')
        || (a.style || '').localeCompare(b.style || ''));
      this.localFontSearchWrap.hidden = false;
      this._renderLocalFonts();
      this._resolveLocalNames();
    } catch (err) {
      this.localFontSub.textContent = '没有读取到本机字体';
      const msg = err && err.name === 'NotAllowedError'
        ? '授权被拒绝。刷新页面后重新点「本机字体」可以再问一次；也可以直接把字体文件拖进来。'
        : `读取失败：${err && err.message ? err.message : err}`;
      this.localFontList.innerHTML = `<div class="sec-empty">${this._escape(msg)}</div>`;
    }
  }

  /** 列表里优先显示字体自带的中文名，其次英文名 */
  _localDisplayName(f) {
    const meta = f._meta;
    if (meta && meta.zh) return meta.zh;
    return f.family || f.fullName || f.postscriptName || '';
  }

  /** 中文名 / 英文名并排：主标题给中文，副标题留英文，方便对照 */
  _localSubName(f) {
    const zh = f._meta && f._meta.zh;
    const en = (f._meta && f._meta.en) || f.family || '';
    if (zh && en && zh !== en) return en;
    return f.postscriptName || '';
  }

  /** 中文字体判定：OS/2 里声明了 CJK 统一表意区，或者名字本身是中文 */
  _isCjkFont(f) {
    if (f._meta && f._meta.cjk) return true;
    const text = `${this._localDisplayName(f)} ${f.family || ''}`;
    return /[\u3400-\u9FFF]/.test(text);
  }

  _renderLocalFonts() {
    const all = this._localFonts || [];
    const q = (this.localFontSearch.value || '').trim().toLowerCase();
    const f2 = this._localFilter;

    const cnCount = all.filter((f) => this._isCjkFont(f)).length;
    const passType = (f) => f2 === 'all' || (f2 === 'cn' ? this._isCjkFont(f) : !this._isCjkFont(f));
    const typed = all.filter(passType);
    const hay = (f) => `${this._localDisplayName(f)} ${this._localSubName(f)} ${f.family || ''} ${f.fullName || ''} ${f.postscriptName || ''} ${f.style || ''}`.toLowerCase();
    const hit = q ? typed.filter((f) => hay(f).includes(q)) : typed;

    // 带中文名之后再按中文名排，没解析出中文名的先按英文名
    hit.sort((a, b) => this._localDisplayName(a).localeCompare(this._localDisplayName(b), 'zh-Hans-CN')
      || (a.style || '').localeCompare(b.style || ''));

    this.localFontSub.textContent =
      `已安装 ${all.length} 个 · 中文 ${cnCount} · 英文 ${all.length - cnCount}` +
      (q || f2 !== 'all' ? ` · 当前 ${hit.length} 个` : '') +
      (hit.length > 300 ? ' · 只列前 300 个，输入关键字缩小范围' : '') +
      (this._localResolving ? ' · 正在读取中文名…' : '');

    // 分类计数挂在 chip 上
    if (this.localFontFilters) {
      const mapCount = { all: all.length, cn: cnCount, en: all.length - cnCount };
      this.localFontFilters.querySelectorAll('.lf-chip').forEach((b) => {
        const k = b.dataset.f;
        const base = { all: '全部', cn: '中文字体', en: '英文字体' }[k];
        b.textContent = `${base} ${mapCount[k] || 0}`;
        b.classList.toggle('is-active', k === f2);
      });
    }

    if (!hit.length) {
      this.localFontList.innerHTML = '<div class="sec-empty">没有匹配的字体，换个关键字或切回「全部」。</div>';
      this._localRowRefs.clear();
      return;
    }

    this._localFontMap.clear();
    this._localRowRefs.clear();
    const rows = hit.slice(0, 300).map((f) => {
      this._localFontMap.set(f.postscriptName, f);
      const name = this._localDisplayName(f);
      const sub = this._localSubName(f);
      return `<button class="local-item" type="button" data-ps="${this._escape(f.postscriptName || '')}">` +
        `<span class="lf-name">${this._escape(name)}</span>` +
        (f.style ? `<span class="lf-style">${this._escape(f.style)}</span>` : '') +
        `<span class="lf-ps" title="${this._escape(f.postscriptName || '')}">${this._escape(sub)}</span>` +
        '</button>';
    });
    this.localFontList.innerHTML = rows.join('');

    // 记住每一行的两个文本节点，解析出中文名后就地换字，不整表重绘
    this.localFontList.querySelectorAll('.local-item').forEach((el) => {
      this._localRowRefs.set(el.dataset.ps, {
        nameEl: el.querySelector('.lf-name'),
        subEl: el.querySelector('.lf-ps')
      });
    });
  }

  /** 读 font 的 name / OS/2 两张小表，拿本地化名字并判断是否中文字体 */
  async _readFontMeta(f) {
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
      const dir = await this._readFaceMeta(blob, dirOff);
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
  async _readFaceMeta(blob, dirOff) {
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

  /** 逐批把中文名补进列表；478 个字体也就几百次 1KB 级读取，分批并发避免串行拖长 */
  async _resolveLocalNames() {
    if (this._localResolving) return;
    const list = (this._localFonts || []).filter((f) => !f._meta);
    if (!list.length) return;
    this._localResolving = true;
    const BATCH = 12;
    for (let i = 0; i < list.length; i += BATCH) {
      await Promise.all(list.slice(i, i + BATCH).map(async (f) => {
        try { f._meta = await this._readFontMeta(f); }
        catch (e) { f._meta = { zh: '', en: f.family || '', cjk: false }; }
      }));
      this._patchLocalRows();
      await new Promise((r) => setTimeout(r, 0));   // 让出主线程，列表滚动不卡
    }
    this._localResolving = false;
    this._renderLocalFonts();     // 全部解析完，按中文名重排一次
  }

  /** 就地改名字，不重建 DOM，避免解析过程中列表跳动 */
  _patchLocalRows() {
    if (!this._localRowRefs.size) return;
    this._localRowRefs.forEach((refs, ps) => {
      const f = this._localFontMap.get(ps);
      if (!f) return;
      const name = this._localDisplayName(f);
      if (refs.nameEl.textContent !== name) refs.nameEl.textContent = name;
      const sub = this._localSubName(f);
      if (refs.subEl.textContent !== sub) {
        refs.subEl.textContent = sub;
        refs.subEl.title = f.postscriptName || '';
      }
    });
    const all = this._localFonts || [];
    const cn = all.filter((f) => this._isCjkFont(f)).length;
    this.localFontSub.textContent =
      `已安装 ${all.length} 个 · 中文 ${cn} · 英文 ${all.length - cn}` +
      (this._localResolving ? ' · 正在读取中文名…' : '');
  }

  async _useLocalFont(ps) {
    const entry = this._localFontMap.get(ps);
    if (!entry) return;
    if (this._libLoading) {
      this.toast('正在加载另一款字体，请稍候');
      return;
    }
    this.toast(`正在读取「${entry.family || entry.fullName}」…`);
    try {
      const blob = await entry.blob();
      const type = (blob.type || '').toLowerCase();
      const map = { 'font/ttf': 'ttf', 'font/otf': 'otf', 'font/woff': 'woff', 'font/woff2': 'woff2', 'font/collection': 'ttc' };
      const ext = map[type] || (/\.(otf|otc)$/i.test(entry.postscriptName || '') ? 'otf' : 'ttf');
      if (!this._checkExt(ext)) return;
      const file = new File([blob], `${entry.postscriptName || entry.fullName}.${ext}`, { type: blob.type || 'font/ttf' });
      this.activeFontPath = '';          // 本机字体没有远端地址，下拉框回到未选中
      this._syncLibActive();
      this.localFontModal.hidden = true;
      await this.loadFile(file, { family: entry.family || entry.fullName || '' });
    } catch (err) {
      this.toast(`读取字体失败：${err && err.message ? err.message : err}`, true);
    }
  }

  _checkExt(ext) {
    if (['ttf', 'otf', 'woff', 'ttc', 'otc'].includes(ext)) return true;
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
    this._hashCache = new Map();
    this._scan = null;
    this.hideBlank = false;
    this._syncHideBlank();
    this.selected.clear();
    this._updateSelBar();
    this._refreshPicked();
    this.selIdx = -1;
    this.selCp = null;
    this._clearPinyin();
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
    this._applyLinkState();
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

    this._cjkCpCount = 0;
    for (const cp of this.allCodePoints) if (this._isCJK(cp)) this._cjkCpCount++;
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
    this.selected.clear();
    this._updateSelBar();
    this._setSelectMode(false);
    this.selIdx = -1;
    this.selCp = null;
    this._clearPinyin();
    if (this.similarModal) this.similarModal.hidden = true;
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
      this._startFromLinkOrHistory();
    } catch (err) {
      // 本地 file:// 打开时拿不到清单是正常现象，静默降级为「只用上传」
      this.libCard.hidden = true;
    }
  }

  /* ---------- 深链 ----------
   * 地址栏带着 ?font=<路径>&char=<字>&view=glyph 时，直接还原「哪款字体、哪个字」，
   * 方便把一个字发给别人。字体可能还没拉下来，所以状态先存着，等字体就绪再执行。
   */

  _parseLink() {
    let sp;
    try { sp = new URLSearchParams(location.search); } catch (e) { return; }
    const font = sp.get('font');
    const ch = sp.get('char');
    const view = sp.get('view');
    if (font) this._linkFont = font;
    if (view === 'glyph' || view === 'char') this._linkView = view;
    if (ch) {
      if (/^u\+[0-9a-f]{2,6}$/i.test(ch)) this._linkChar = parseInt(ch.slice(2), 16);
      else if (/^[0-9a-f]{4,6}$/i.test(ch)) this._linkChar = parseInt(ch, 16);
      else this._linkChar = ch.codePointAt(0);
    }
  }

  /** 有深链就用深链里的字体，否则回落到上次用过的 */
  _startFromLinkOrHistory() {
    if (this._linkFont && this.libData) {
      // 链接里可能写路径、文件名、字体名，甚至「字体名.woff」，逐个对一遍
      const raw = this._linkFont;
      const base = raw.split('/').pop();
      const stem = base.replace(/\.(woff2?|ttf|otf|ttc|otc)$/i, '');
      const entry = this.libData.fonts.find((f) => {
        const fbase = (f.path || '').split('/').pop();
        return f.path === raw || f.file === raw || f.name === raw
          || f.name === stem || f.file === base || fbase === base;
      });
      if (entry) {
        this.libSelect.value = entry.path;
        this.loadBuiltin(entry);
        return;
      }
      // 本机字体（KaiTi.ttf 这类）不在内置库里，链接本来就还原不出来：
      // 不弹错，静默回落到上次用的字体，地址栏随后会被 _syncUrl 洗掉这一段
      this._linkFont = null;
    }
    this._restoreFont();
  }

  /** 字体解析完后执行深链里的视图切换 / 定位到某个字 */
  _applyLinkState() {
    if (this._linkView === 'glyph') this.setView('glyph', true);
    const cp = this._linkChar;
    this._linkChar = null;
    if (cp === null) {
      // 没有要定位的字，也顺手把地址栏洗一遍：无效的 font 参数（本机字体）会在这被清掉
      this._syncUrl(null);
      return;
    }
    if (!this.cpToGid.has(cp)) {
      this.toast(`链接里的字不在该字体中：U+${this._hex(cp)}`, true);
      this._syncUrl(null);
      return;
    }
    requestAnimationFrame(() => {
      this.renderGrid();
      const idx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
      if (idx >= 0) this._selectIndex(idx);
      this.openDetail(cp);
    });
  }

  /** 把当前字体 / 字写回地址栏，复制出去的链接就能直接落到同一个字 */
  _syncUrl(cp) {
    const sp = new URLSearchParams();
    // 只有内置字库里的字体有稳定地址；本机字体 / 临时拖入的文件写进链接也是无效的，
    // 别人打开只会找不到，所以干脆不写，只把字带过去
    const fontKey = this.activeFontPath || '';
    if (fontKey) sp.set('font', fontKey);
    if (cp !== undefined && cp !== null) sp.set('char', String.fromCodePoint(cp));
    if (this.viewMode === 'glyph') sp.set('view', 'glyph');
    const qs = sp.toString();
    try {
      history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    } catch (e) { /* file:// 或部分内嵌环境不支持，忽略 */ }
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
      this._clearPinyin();
      return;
    }

    // 纯字母当拼音查（只对中文字体开，否则拉丁字库输入 abc 会被误当拼音）
    if (/^[a-z]{2,18}$/i.test(this.query) && this._cjkCpCount >= 200) {
      this._lookupPinyin(this.query.toLowerCase());
      return;
    }
    this._clearPinyin();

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

  /* ================= 拼音反查 =================
   * data/dict/pinyin.json 是「无声调音节 -> 该读音下的全部字」，50 KB 左右，
   * 只在第一次输入字母时拉一次。查出来后再跟当前字体的 cmap 求交集。
   */

  _pinyin() {
    if (this._pinyinPromise === undefined) {
      this._pinyinPromise = fetch(`${this.dictUrl}pinyin.json?v=${this.dictVer}`, { cache: 'force-cache' })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);
    }
    return this._pinyinPromise;
  }

  _clearPinyin(silent) {
    const had = !!this.pinyinCps;
    this.pinyinCps = null;
    this._pyToken = (this._pyToken || 0) + 1;
    if (this.pinyinPanel) this.pinyinPanel.hidden = true;
    if (had && !silent) this.renderGrid();
  }

  async _lookupPinyin(syl) {
    const token = (this._pyToken = (this._pyToken || 0) + 1);
    const index = await this._pinyin();
    // 请求回来时用户可能已经改了输入
    if (token !== this._pyToken || !this.query || this.query.toLowerCase() !== syl) return;

    this.pinyinPanel.hidden = false;
    this.searchTip.hidden = true;

    if (!index) {
      this.pinyinCps = null;
      this.pinyinHead.innerHTML = '拼音索引没有加载成功，先按字符或码点搜索吧。';
      this.pinyinChars.innerHTML = '';
      this.renderGrid();
      return;
    }

    const collect = (bag, str) => { for (const ch of str) bag.push(ch.codePointAt(0)); };
    const exact = [];
    const approx = [];
    collect(exact, index[syl] || '');
    const prefixed = Object.keys(index).filter((k) => k !== syl && k.startsWith(syl)).sort();
    prefixed.forEach((k) => collect(approx, index[k]));

    const seen = new Set();
    let cps = [];
    for (const cp of exact.concat(approx)) {
      if (seen.has(cp)) continue;
      seen.add(cp);
      cps.push(cp);
    }
    const dictCount = cps.length;
    cps = cps.filter((cp) => this.cpToGid.has(cp));
    // 真有轮廓的排前面，空占位排后面，和格子里的视觉顺序一致
    cps.sort((a, b) => {
      const ba = this._isBlankGid(this.cpToGid.get(a)) ? 1 : 0;
      const bb = this._isBlankGid(this.cpToGid.get(b)) ? 1 : 0;
      return ba - bb || a - b;
    });

    this.pinyinCps = new Set(cps);

    const exactN = String(index[syl] || '').length;
    this.pinyinHead.innerHTML =
      `拼音 <span class="k">${this._escape(syl)}</span> · 完全匹配 ${exactN} 字` +
      (prefixed.length ? ` · 同前缀音节 ${prefixed.length} 个` : '') +
      ` · 本字体收录 <b>${cps.length}</b> 字` +
      `<span class="pp-more">点字直接看写法</span>`;

    if (!cps.length) {
      this.pinyinChars.innerHTML = `<div class="pp-empty">字典里${dictCount ? '有' : '没有'}这个读音，但当前字体没有收录${
        dictCount ? `那 ${dictCount} 个字中的任何一个` : '这个读音的字'
      }。</div>`;
    } else {
      const MAX = 260;
      const shown = cps.slice(0, MAX);
      this.pinyinChars.innerHTML = shown
        .map((cp) => {
          const blank = this._isBlankGid(this.cpToGid.get(cp));
          return `<button class="pp-chip${blank ? ' is-blank' : ''}" type="button" data-cp="${cp}" title="U+${this._hex(cp)}${blank ? ' · 空字形' : ''}">${String.fromCodePoint(cp)}</button>`;
        })
        .join('');
      this.pinyinChars.querySelectorAll('.pp-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cp = Number(btn.dataset.cp);
          const idx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
          if (idx >= 0) this._selectIndex(idx);
          this.openDetail(cp);
        });
      });
      if (cps.length > MAX) {
        this.pinyinHead.innerHTML += `<span class="pp-more">只列出前 ${MAX} 个</span>`;
      }
    }

    this.renderGrid();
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
    if (this.pinyinCps) {
      const set = this.pinyinCps;
      list = list.filter((e) =>
        e.type === 'cp' ? set.has(e.cp) : e.cps.some((cp) => set.has(cp))
      );
    }
    if (this.hideBlank) {
      // 开关打开时一定已经统计完（_toggleHideBlank 里会补算）
      list = list.filter((e) => !this._isBlankEntry(e));
    }
    if (this.category !== 'all') {
      const test = this._testOf(this.category);
      list = list.filter((e) => test(e.type === 'cp' ? e.cp : e.cps[0]));
    }
    // 拼音模式下 query 是音节而不是字符，别再拿它去比对码点
    if (this.query && !this.pinyinCps) {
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
    // 列表变了，键盘指针按码点重新定位（筛掉、换视图都不至于乱跳）
    this.selIdx = this.selCp === null ? -1 : list.findIndex((en) => this._cpOfEntry(en) === this.selCp);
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
    wrap.dataset.cp = cp;
    if (this.selected.has(cp)) wrap.classList.add('is-picked');
    if (this.selCp === cp) wrap.classList.add('is-sel');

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
    wrap.addEventListener('click', () => {
      if (this.selectMode) {
        if (this._pickHandled) { this._pickHandled = false; return; }
        this._togglePick(cp, wrap);
        return;
      }
      this.selCp = cp;
      this.selIdx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
      this._paintSel();
      this.openDetail(cp);
    });
    return wrap;
  }

  _createGlyphTile(entry, dpr) {
    const wrap = this._tileWrap(this.font.glyphs.get(entry.gid), dpr, this._isBlankGid(entry.gid));
    if (!wrap) return null;
    const cp = entry.cps[0];
    wrap.dataset.cp = cp;
    if (this.selected.has(cp)) wrap.classList.add('is-picked');
    if (this.selCp === cp) wrap.classList.add('is-sel');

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
    wrap.addEventListener('click', () => {
      if (this.selectMode) {
        if (this._pickHandled) { this._pickHandled = false; return; }
        this._togglePick(cp, wrap);
        return;
      }
      this.selCp = cp;
      this.selIdx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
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
    this._lastDictEntry = null;
    this._dictToken++;
    document.body.style.overflow = '';
    this._syncUrl(null);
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

  /* ================= 形近字检测 =================
   * 每个字形缩到 24×24 灰度做成 576 位指纹。
   * 全量四万多字形不能两两比，所以按 192 位分块建桶，只有共享至少一个块的字形才比；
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

  _popcount8() {
    if (!this._POP8) {
      this._POP8 = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        this._POP8[i] = (i & 1) + this._POP8[i >> 1];
      }
    }
    return this._POP8;
  }

  _hamming(a, b) {
    const pop = this._popcount8();
    let d = 0;
    for (let i = 0; i < a.length; i++) d += pop[a[i] ^ b[i]];
    return d;
  }

  async _detectSimilar() {
    if (!this.font) return;
    if (this._simRunning) {
      this.similarModal.hidden = false;
      return;
    }
    this._simRunning = true;
    this.similarBtn.disabled = true;
    this.similarBtn.textContent = '检测中…';
    this.similarModal.hidden = false;
    this.similarList.innerHTML = '';
    this.similarSub.textContent = '正在逐个字形算 16×16 轮廓指纹，只跑一次，换字体才算重来…';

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
    const best = new Array(gidList.length).fill(null);
    const buckets = [new Map(), new Map(), new Map()];
    const BLOCK = 24;                     // 每块 24 字节 = 192 位

    gidList.forEach((gid, k) => {
      const { bits } = this._hashCache.get(gid);
      for (let b = 0; b < 3; b++) {
        let key = '';
        for (let j = 0; j < BLOCK; j++) key += String.fromCharCode(bits[b * BLOCK + j]);
        let arr = buckets[b].get(key);
        if (!arr) { arr = []; buckets[b].set(key, arr); }
        arr.push(k);
      }
    });

    const consider = (a, b) => {
      const ha = this._hashCache.get(gidList[a]);
      const hb = this._hashCache.get(gidList[b]);
      if (Math.abs(ha.ink - hb.ink) > INK_TOL) return;
      const d = this._hamming(ha.bits, hb.bits);
      if (d > THRESH) return;
      if (!best[a] || d < best[a].d) best[a] = { d, o: b };
      if (!best[b] || d < best[b].d) best[b] = { d, o: a };
    };

    let pairs = 0;
    for (const bucket of buckets) {
      for (const arr of bucket.values()) {
        if (arr.length < 2 || arr.length > 600) continue;
        for (let a = 0; a < arr.length; a++) {
          for (let b = a + 1; b < arr.length; b++) {
            pairs++;
            consider(arr[a], arr[b]);
          }
        }
      }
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

    const repeats = picked.filter((p) => p.same).length;
    const twins = picked.filter((p) => !p.same && p.d === 0).length;
    this.similarSub.innerHTML = total > 0
      ? `扫描 ${total.toLocaleString()} 个字形（汉字、有轮廓），比较 ${pairs.toLocaleString()} 对，` +
        `找到 <b>${picked.length}</b> 对（互为最像，相似度 ≥ 85%）` +
        (twins ? `，其中 ${twins} 对完全同形（异字共用轮廓）` : '') +
        (repeats ? `、${repeats} 对同字重复` : '') +
        (picked.length > 40 ? '，下面列前 40 对' : '') + '。'
      : '这个字体没有可用于比对的汉字字形。';

    if (!picked.length) {
      this.similarList.innerHTML = '<div class="sec-empty">没有发现形近字形，说明这款字体每个字的轮廓都挺独立。</div>';
    } else {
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
            this.similarModal.hidden = true;
            this._selectCp(cps[0], true);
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

    this._simRunning = false;
    this.similarBtn.disabled = false;
    this.similarBtn.textContent = '形近字检测';
  }

  /** 选中并滚到某个码点（深链、拼音、形近字共用） */
  _selectCp(cp, scroll) {
    const idx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
    if (idx < 0) return false;
    if (scroll === false) {
      this.selIdx = idx;
      this.selCp = cp;
      this._paintSel();
      return true;
    }
    this._selectIndex(idx);
    return true;
  }

  /* ================= 字帖 / 分享图 ================= */

  /** 画一个田字格单元，返回 PNG dataURL；ghost=true 时用淡色做描红底 */
  _cellImage(gid, px, ghost) {
    const d = 2;
    const cv = document.createElement('canvas');
    cv.width = px * d;
    cv.height = px * d;
    const ctx = cv.getContext('2d');
    ctx.scale(d, d);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px, px);
    ctx.strokeStyle = '#e3b8b8';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, px - 1, px - 1);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#eccccc';
    ctx.beginPath();
    ctx.moveTo(px / 2, 0); ctx.lineTo(px / 2, px);
    ctx.moveTo(0, px / 2); ctx.lineTo(px, px / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const glyph = this.font.glyphs.get(gid);
    const upm = this.font.unitsPerEm || 1000;
    const size = px * 0.76;
    const scale = size / upm;
    const adv = (glyph.advanceWidth || upm) * scale;
    const x = Math.max(2, (px - adv) / 2);
    const y = (px + size * 0.76) / 2;
    ctx.globalAlpha = ghost ? 0.16 : 0.94;
    try {
      const p = glyph.getPath(x, y, size);
      p.fill = ghost ? '#4452d8' : '#20242e';
      p.draw(ctx);
    } catch (e) { /* ignore */ }
    ctx.globalAlpha = 1;
    return cv.toDataURL('image/png');
  }

  _openWorksheet(cps) {
    if (!this.font) return;
    let list = (cps || []).filter((cp) => this.cpToGid.has(cp));
    if (!list.length && this.currentDetailCp !== null) list = [this.currentDetailCp];
    if (!list.length) {
      this.toast('先勾几个字，或打开一个字再点「单字字帖」', true);
      return;
    }
    list = list.slice(0, 40);

    const cellHtml = (src) => `<div class="cell"><img src="${src}" alt=""></div>`;
    const rows = list.map((cp) => {
      const gid = this.cpToGid.get(cp);
      const model = this._cellImage(gid, 150, false);
      const ghost = this._cellImage(gid, 150, true);
      const traces = Array.from({ length: 5 }, () => cellHtml(ghost)).join('');
      return `<section class="row">
        <div class="cap">${this._escape(String.fromCodePoint(cp))} · U+${this._hex(cp)}</div>
        <div class="cells">${cellHtml(model)}${traces}</div>
      </section>`;
    }).join('');

    const title = `${this.fontNameEl.textContent || '字体'} · 田字格字帖`;
    const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${this._escape(title)}</title>
<style>
  @page { size: A4 portrait; margin: 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 18px; color: #1b1f27;
         font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; }
  .bar { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
  .bar button { height: 32px; padding: 0 14px; border: 1px solid #d8dbe2; border-radius: 8px;
                background: #fff; font-size: 13px; cursor: pointer; }
  .bar button.primary { background: #4c5cf5; border-color: #4c5cf5; color: #fff; }
  .bar span { font-size: 12px; color: #98a1b0; }
  h1 { font-size: 16px; margin: 0 0 2px; }
  .sub { font-size: 11.5px; color: #98a1b0; margin-bottom: 14px; }
  .row { break-inside: avoid; page-break-inside: avoid; margin-bottom: 7mm; }
  .cap { font-size: 11px; color: #98a1b0; margin-bottom: 3px;
         font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
  .cells { display: grid; grid-template-columns: repeat(6, 1fr); gap: 3px; }
  .cell { border: 0; }
  .cell img { display: block; width: 100%; height: auto; }
  @media print { body { padding: 0; } .bar { display: none; } .row { margin-bottom: 5mm; } }
</style></head>
<body>
  <div class="bar">
    <button class="primary" onclick="window.print()">打印 / 存为 PDF</button>
    <span>A4 纵向 · 每行 1 个范字 + 5 个描红格 · 共 ${list.length} 字</span>
  </div>
  <h1>${this._escape(title)}</h1>
  <div class="sub">${this._escape(this.fileName || '')} · 生成于 ${new Date().toLocaleDateString('zh-CN')}</div>
  ${rows}
</body></html>`;

    const w = window.open('', '_blank');
    if (!w) {
      this.toast('浏览器拦截了新窗口，请允许弹窗后再试', true);
      return;
    }
    w.document.open();
    w.document.write(html);
    w.document.close();
    this.toast(`字帖已生成：${list.length} 个字`);
  }

  /** 把当前字排成一张 1080×1350 的方形分享图 */
  _shareCard() {
    const cp = this.currentDetailCp;
    if (cp === null || cp === undefined) return;
    const gid = this.cpToGid.get(cp);
    if (gid === undefined) return;

    const W = 1080;
    const H = 1350;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');

    // 纸底 + 细框
    ctx.fillStyle = '#fbfaf6';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#e4ddcf';
    ctx.lineWidth = 2;
    ctx.strokeRect(46, 46, W - 92, H - 92);

    const d = this._lastDictEntry || {};
    const ch = String.fromCodePoint(cp);
    const family = this.fontNameEl.textContent || '';

    ctx.fillStyle = '#9a9384';
    ctx.font = '500 22px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('字体字形查看器', 92, 118);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#b8b1a1';
    ctx.fillText(`U+${this._hex(cp)}`, W - 92, 118);

    // 淡田字格，衬在字形下面
    const gx = 190, gy = 220, gs = 700;
    ctx.strokeStyle = 'rgba(180, 170, 150, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([7, 7]);
    ctx.beginPath();
    ctx.moveTo(gx + gs / 2, gy); ctx.lineTo(gx + gs / 2, gy + gs);
    ctx.moveTo(gx, gy + gs / 2); ctx.lineTo(gx + gs, gy + gs / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 字形
    const upm = this.font.unitsPerEm || 1000;
    const size = 640;
    const scale = size / upm;
    const glyph = this.font.glyphs.get(gid);
    const adv = (glyph.advanceWidth || upm) * scale;
    const x = (W - adv) / 2;
    const y = gy + (gs + size * 0.76) / 2;
    ctx.fillStyle = '#1b1f27';
    try {
      const p = glyph.getPath(x, y, size);
      p.fill = '#1b1f27';
      p.draw(ctx);
    } catch (e) { /* ignore */ }

    // 字 / 读音
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1b1f27';
    ctx.font = '600 46px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    const read = [d.p, d.r ? `部首 ${d.r}` : '', d.s ? `${d.s} 画` : ''].filter(Boolean).join('　');
    ctx.fillText(ch, W / 2, 1052);
    ctx.font = '500 34px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#6c6659';
    if (read) ctx.fillText(read, W / 2, 1104);

    ctx.font = '400 26px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#8b8474';
    ctx.fillText(family, W / 2, 1180);

    ctx.strokeStyle = '#e4ddcf';
    ctx.beginPath();
    ctx.moveTo(300, 1222);
    ctx.lineTo(W - 300, 1222);
    ctx.stroke();

    ctx.font = '400 20px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.fillStyle = '#b0a999';
    ctx.fillText('github.cary.fun', W / 2, 1268);

    cv.toBlob((blob) => {
      if (!blob) { this.toast('分享图生成失败', true); return; }
      this._download(blob, `分享图-${ch}-${this._safeName(family)}.png`);
      this.toast('分享图已保存');
    }, 'image/png');
  }

  _download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  _safeName(s) {
    return String(s || '字体').replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 40);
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
