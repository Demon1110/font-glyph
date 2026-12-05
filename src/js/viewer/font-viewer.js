/**
 * 字体字形查看器 —— 核心类
 * 基于 opentype.js 在浏览器本地解析 TTF / OTF / WOFF / TTC，不上传任何文件。
 *
 * 两种视图：
 *   char  —— 按字符列出（cmap 里能打出来的字）
 *   glyph —— 按字形轮廓去重列出（多个字共用同一轮廓时合并成一格）
 * 点击任意一项打开详情：查看该字的全部写法变体，以及共用同一字形的其他字符。
 *
 * 这个文件只放「必须有实例才能干活」的部分：DOM 取号、事件绑定、字体加载与索引、
 * 筛选与列表。网格渲染、详情弹窗、导出、TTF 写出、形近字、字帖分享图各自一个模块，
 * 以 mixin 形式挂到同一个原型上。
 */

import { unwrapTtc, faceNameFromBuffer, readFontMeta } from '../core/fontkit.js';
import { DictStore } from '../core/dict.js';
import { copyText, escHtml, hex, size, toast } from '../core/dom.js';
import { installGrid } from './grid.js';
import { installDetail } from './detail.js';
import { installExport } from './export.js';
import { installTtf } from './ttf.js';
import { installSimilar } from './similar.js';
import { installShare } from './share.js';
import { installStrokes } from '../core/strokes.js';
import { SITE_ROOT } from '../core/paths.js';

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
    this.dictUrl = opts.dictUrl || `${SITE_ROOT}data/dict/`;
    this.dictVer = opts.dictVer || '1';   // 数据重新生成时改这个版本号，顶掉旧缓存
    this.dictStore = new DictStore({ url: this.dictUrl, ver: this.dictVer });
    this._dictToken = 0;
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
    // 派生结果缓存，换字体时统一失效（见 _applyFont）
    this._filterCache = null;           // 筛选后的列表
    this._countsCache = null;           // 各分类数量
    this._tokenCache = null;            // 解析过的查询串
    this._pathCache = null;             // 字形轮廓路径
    this._pinyinVersion = 0;            // 拼音结果换一次 +1，给筛选键用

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
    this.libUrl = opts.libUrl || `${SITE_ROOT}fonts/fonts.json`;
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
    if (this.localFontClose) this.localFontClose.addEventListener('click', () => { this.localFontModal.hidden = true; this._syncBodyScroll(); });
    if (this.localFontModal) {
      const lfBack = this.localFontModal.querySelector('[data-close-local]');
      if (lfBack) lfBack.addEventListener('click', () => { this.localFontModal.hidden = true; this._syncBodyScroll(); });
      this.localFontList.addEventListener('click', (e) => {
        const btn = e.target.closest('.local-item');
        if (btn) this._useLocalFont(btn.dataset.ps);
      });
    }
    if (this.localFontSearch) {
      // 400 多个字体每敲一个键就整表重排一次太浪费，等手停下来再算
      this.localFontSearch.addEventListener('input', () => {
        clearTimeout(this._localSearchTimer);
        this._localSearchTimer = setTimeout(() => this._renderLocalFonts(), 120);
      });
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
    this.similarClose.addEventListener('click', () => { this.similarModal.hidden = true; this._syncBodyScroll(); });
    const simBack = this.similarModal.querySelector('[data-close-similar]');
    if (simBack) simBack.addEventListener('click', () => { this.similarModal.hidden = true; this._syncBodyScroll(); });

    this._parseLink();
    this._initLibrary();
  }

  /* ================= 键盘操作 ================= */

  _onKeydown(e) {
    if (e.key === 'Escape') {
      // 详情弹窗可能叠在「形近字」上面，先关最上面那层
      if (!this.modal.hidden) { this.closeDetail(); return; }
      if (this.localFontModal && !this.localFontModal.hidden) {
        this.localFontModal.hidden = true;
        this._syncBodyScroll();
        return;
      }
      if (this.similarModal && !this.similarModal.hidden) {
        this.similarModal.hidden = true;
        this._syncBodyScroll();
        return;
      }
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

  /* ---------- 二进制解析：实现见 core/fontkit.js ---------- */

  /** 读内存里某个字面的中英文名，给 TTC 挑字面用 */
  _faceNameFromBuffer(dv, base) {
    return faceNameFromBuffer(dv, base);
  }

  /** 把 TTC 里的一个 Face 重新拼成独立 sfnt（ttf / otf 皆可） */
  _unwrapTtc(buffer, hint = '') {
    return unwrapTtc(buffer, hint);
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
    this._syncBodyScroll();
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
      this.localFontList.innerHTML = `<div class="sec-empty">${escHtml(msg)}</div>`;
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
    return this._localDerived(f).cjk;
  }

  /** 本机字体的派生字段（可搜文本、是否中文）：名字要读表才知道，算一次缓存住 */
  _localDerived(f) {
    const d = f._d;
    if (d && d.meta === f._meta) return d;
    const name = this._localDisplayName(f);
    const hay = `${name} ${this._localSubName(f)} ${f.family || ''} ${f.fullName || ''} ${f.postscriptName || ''} ${f.style || ''}`.toLowerCase();
    const cjk = !!(f._meta && f._meta.cjk) || /[\u3400-\u9FFF]/.test(`${name} ${f.family || ''}`);
    f._d = { meta: f._meta, hay, cjk };
    return f._d;
  }

  _renderLocalFonts() {
    const all = this._localFonts || [];
    const q = (this.localFontSearch.value || '').trim().toLowerCase();
    const f2 = this._localFilter;

    const cnCount = all.reduce((n, f) => n + (this._isCjkFont(f) ? 1 : 0), 0);
    const passType = (f) => f2 === 'all' || (f2 === 'cn') === this._isCjkFont(f);
    const typed = f2 === 'all' ? all : all.filter(passType);
    const hit = q ? typed.filter((f) => this._localDerived(f).hay.includes(q)) : typed.slice();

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
      return `<button class="local-item" type="button" data-ps="${escHtml(f.postscriptName || '')}">` +
        `<span class="lf-name">${escHtml(name)}</span>` +
        (f.style ? `<span class="lf-style">${escHtml(f.style)}</span>` : '') +
        `<span class="lf-ps" title="${escHtml(f.postscriptName || '')}">${escHtml(sub)}</span>` +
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
  /* ---------- 本机字体的 name / OS/2 读取：实现见 core/fontkit.js ---------- */

  /** 读 font 的 name / OS/2 两张小表，拿本地化名字并判断是否中文字体 */
  async _readFontMeta(f) {
    return readFontMeta(f);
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
      this._syncBodyScroll();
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
    this._filterCache = null;
    this._countsCache = null;
    this._tokenCache = null;
    this._pathCache = null;
    this._pinyinVersion = 0;
    this._simResult = null;
    this._simToken = (this._simToken || 0) + 1;   // 让还在跑的形近字检测自己收手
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
    this.allCodePoints = (() => {
      // 码点本来就是整数：直接收数字再排序，不要先生成 4 万个字符串键再转回来
      const map = (font.tables.cmap && font.tables.cmap.glyphIndexMap) || {};
      const cps = [];
      for (const key in map) cps.push(Number(key));
      cps.sort((a, b) => a - b);
      return cps;
    })();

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

    // 每个字形所属「同一字的写法组」大小，给字形列表打角标用
    this.variantCount = new Array(n).fill(1);
    this._hasVariantBadges = false;
    for (const arr of this.variantGroups.values()) {
      if (arr.length < 2) continue;
      this._hasVariantBadges = true;
      for (const gid of arr) this.variantCount[gid] = arr.length;
    }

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
    // 绝大多数（几万个）字形名本来就没有后缀，先挡住，省掉三次正则
    if (name.indexOf('.') < 0) return name;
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
    this._hasVariantBadges = false;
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

  /** 各分类在当前视图下的数量：一次遍历数完三档，顺带按视图缓存 */
  _counts() {
    const key = this.viewMode;
    if (this._countsCache && this._countsCache.key === key) return this._countsCache.n;

    const n = { all: 0, cjk: 0, latin: 0, symbol: 0 };
    if (this.viewMode === 'glyph') {
      n.all = this.glyphToCodepoints.size;
      for (const cps of this.glyphToCodepoints.values()) {
        const cp = cps[0];
        if (this._isCJK(cp)) n.cjk++;
        else if (this._isLatin(cp)) n.latin++;
        else n.symbol++;
      }
    } else {
      n.all = this.allCodePoints.length;
      for (const cp of this.allCodePoints) {
        if (this._isCJK(cp)) n.cjk++;
        else if (this._isLatin(cp)) n.latin++;
        else n.symbol++;
      }
    }
    this._countsCache = { key, n };
    return n;
  }

  /** 各分类在当前视图下的数量 */
  _countFor(category) {
    const n = this._counts();
    return n[category] === undefined ? n.all : n[category];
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
    this._pinyinVersion = (this._pinyinVersion || 0) + 1;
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
      this._pinyinVersion = (this._pinyinVersion || 0) + 1;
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
    this._pinyinVersion = (this._pinyinVersion || 0) + 1;

    const exactN = String(index[syl] || '').length;
    this.pinyinHead.innerHTML =
      `拼音 <span class="k">${escHtml(syl)}</span> · 完全匹配 ${exactN} 字` +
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
    // 筛选条件没变就直接复用上一份：网格重绘、导出清单、生成子集都会来问，
    // 4 万条上每问一次就要过三遍 filter，不能再重算
    const key = this._filterKey();
    if (this._filterCache && this._filterCache.key === key) return this._filterCache.list;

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
      const tokens = this._filterTokens();
      if (tokens.size) {
        list = list.filter((e) =>
          e.type === 'cp' ? tokens.has(e.cp) : e.cps.some((cp) => tokens.has(cp))
        );
      }
    }
    this._filterCache = { key, list };
    return list;
  }

  /** 影响筛选结果的全部输入，任一变化都要重算 */
  _filterKey() {
    return [
      this.viewMode,
      this.hideBlank ? 1 : 0,
      this.category,
      this.pinyinCps ? `p${this._pinyinVersion || 0}` : '',
      this.pinyinCps ? '' : this.query
    ].join('|');
  }

  /** 解析过的查询串按原样缓存：Set 供过滤用，逐条 includes 换成了 O(1) */
  _filterTokens() {
    const q = this.query || '';
    if (this._tokenCache && this._tokenCache.q === q) return this._tokenCache.set;
    const set = new Set(this._parseTokens(q));
    this._tokenCache = { q, set };
    return set;
  }

  _filteredCodePoints() {
    return this._filteredEntries().flatMap((e) => (e.type === 'cp' ? [e.cp] : e.cps));
  }

  /* ================= 工具方法 ================= */

  _hex(cp) {
    return hex(cp);
  }

  _size(bytes) {
    return size(bytes);
  }

  _copy(text, msg) {
    copyText(text, () => this.toast(msg || '已复制'), () => this.toast('当前环境不支持自动复制，请手动选中', true));
  }

  toast(msg, isError) {
    toast(this.toastEl, msg, isError);
  }

  /** 供外部调用：校验单个字符是否被字体支持 */
  hasChar(ch) {
    if (!this.font) return false;
    return this.cpToGid.has(ch.codePointAt(0));
  }
}
installGrid(FontViewer);
installDetail(FontViewer);
installExport(FontViewer);
installTtf(FontViewer);
installSimilar(FontViewer);
installShare(FontViewer);
installStrokes(FontViewer);

export { FontViewer };
