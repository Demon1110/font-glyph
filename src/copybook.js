/**
 * 字帖生成器
 *
 * 选一款字体 → 输入要练的字 → 配纸张、格线、范字/描红/空格比例 → 实时预览 → 打印或存 PDF。
 * 全部在浏览器内完成：字体只在本机内存里解析，文字与设置也不会上传。
 *
 * 字帖本体是一段自包含的 HTML（样式内联、字形是矢量 path），放进 iframe 里预览，
 * 打印时直接调 iframe 的 print()，所以预览所见就是打印所得；同一段 HTML 也能下载留存。
 *
 * TTC 拆面、本机字体读中文名这几段二进制读取与字形查看器完全一样，
 * 这里直接借用 FontViewer 原型上的实现，避免两份代码各自演化。
 */
/** 标点：CJK 与西文标点都算（～ 是符号类，单独补上） */
const PUNCT_RE = /[\p{P}～]/u;

/** canvas 里画字帖用的字体栈：正文与缺字兜底 */
const PNG_FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const PNG_KAI = '"KaiTi", "STKaiti", "Kaiti SC", "SimSun", "Songti SC", "Noto Serif CJK SC", serif';
const GRID_NAME = { tian: '田字格', mi: '米字格', fang: '方格', hui: '回宫格' };

class CopybookMaker {
  constructor() {
    const $ = (id) => document.getElementById(id);

    this.libSelect = $('libSelect');
    this.localFontBtn = $('localFontBtn');
    this.pickBtn = $('pickBtn');
    this.fileInput = $('fileInput');
    this.fontState = $('fontState');
    this.fontCur = $('fontCur');
    this.fontSample = $('fontSample');
    this.fontCurName = $('fontCurName');
    this.fontCurSub = $('fontCurSub');

    this.charsInput = $('charsInput');
    this.charCount = $('charCount');
    this.missInfo = $('missInfo');
    this.formula = $('formula');

    this.status = $('status');
    this.frame = $('sheetFrame');
    this.emptyState = $('emptyState');
    this.printBtn = $('printBtn');
    this.pngBtn = $('pngBtn');
    this.downloadBtn = $('downloadBtn');
    this.copyLinkBtn = $('copyLinkBtn');
    this.printTip = $('printTip');
    this.printTipClose = $('printTipClose');
    this.resetBtn = $('resetBtn');
    this.resetHint = $('resetHint');

    this.localFontModal = $('localFontModal');
    this.localFontClose = $('localFontClose');
    this.localFontList = $('localFontList');
    this.localFontSub = $('localFontSub');
    this.localFontSearch = $('localFontSearch');
    this.localFontSearchWrap = $('localFontSearchWrap');
    this.localFontFilters = $('localFontFilters');
    this.toastEl = $('toast');

    // 字体查看器里的二进制读取工具（只调用纯计算的方法，不碰它的 DOM）
    this.tools = Object.create(window.FontViewer.prototype);

    this.PAPER = {
      A4: [210, 297],
      A5: [148, 210],
      B5: [176, 250],
      Letter: [215.9, 279.4]
    };
    this.PRESETS = {
      qianziwen: '天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈剑号巨阙珠称夜光果珍李柰菜重芥姜海咸河淡鳞潜羽翔龙师火帝鸟官人皇始制文字乃服衣裳推位让国有虞陶唐',
      baijiaxing: '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄',
      common: '的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从',
      digits: '0123456789'
    };

    // 场景预设：一次把纸张、格线、范字描红比例、标注全配好，之后照旧可以改
    this.SCENES = {
      newchar: {
        label: '生字描红',
        s: { paper: 'A4', orient: 'portrait', cols: 8, margin: 12, grid: 'tian', model: 1, trace: 3, blank: 4,
             traceAlpha: 18, rows: 2, blankRows: 1, progressive: true, caption: 'first',
             showPinyin: true, showRadical: false, showStrokes: false,
             title: '生字练习', nameLine: true, footer: true, pageNo: true }
      },
      poem: {
        label: '古诗抄写',
        s: { paper: 'A4', orient: 'portrait', cols: 10, margin: 14, grid: 'tian', model: 1, trace: 2, blank: 2,
             traceAlpha: 16, rows: 1, blankRows: 0, progressive: false, caption: 'none',
             showPinyin: false, showRadical: false, showStrokes: false,
             title: '古诗抄写', nameLine: true, footer: true, pageNo: true, punctMode: 'model' }
      },
      digits: {
        label: '数字练习',
        s: { paper: 'A5', orient: 'portrait', cols: 6, margin: 12, grid: 'fang', model: 1, trace: 3, blank: 2,
             traceAlpha: 20, rows: 2, blankRows: 0, progressive: true, caption: 'none',
             showPinyin: false, showRadical: false, showStrokes: false, missingMode: 'system',
             title: '数字练习', nameLine: true, footer: false, pageNo: true, punctMode: 'drop' },
        chars: '0123456789'
      },
      big: {
        label: '大字临写',
        s: { paper: 'A4', orient: 'portrait', cols: 4, margin: 10, grid: 'hui', model: 1, trace: 0, blank: 3,
             traceAlpha: 18, rows: 4, blankRows: 1, progressive: false, caption: 'none',
             showPinyin: false, showRadical: false, showStrokes: false,
             title: '大字临写', nameLine: true, footer: true, pageNo: true }
      }
    };

    this.DEFAULTS = {
      chars: '天地玄黄宇宙洪荒',
      paper: 'A4',
      orient: 'portrait',
      cols: 6,
      margin: 12,
      grid: 'tian',
      lineColor: '#d9a3a3',
      model: 1,
      trace: 3,
      blank: 2,
      traceAlpha: 18,
      traceColor: '#e04b4b',
      modelColor: '#1b1f27',
      rows: 1,
      blankRows: 0,
      progressive: true,
      caption: 'first',
      missingMode: 'mark',
      punctMode: 'drop',
      showPinyin: true,
      showRadical: true,
      showStrokes: true,
      title: '田字格字帖',
      nameLine: true,
      footer: true,
      pageNo: true
    };
    this.s = { ...this.DEFAULTS };

    this.font = null;
    this.fontLabel = '';
    this.fontSub = '';
    this.activeFontPath = '';
    this.libData = null;
    this.loading = false;
    this._pathCache = new Map();     // gid -> svg path data
    this.dict = new Map();           // cp -> { p, r, s }
    this._dictShards = new Map();    // 分片 -> Promise
    this._dictPending = new Set();   // 正在查的码点
    this._dictUrl = './data/dict/';
    this._dictVer = '2';
    this._dictAlias = null;

    this._localFonts = null;
    this._localFilter = 'all';
    this._localResolving = false;
    this._renderTimer = 0;
    this._toastTimer = 0;

    this._bindEvents();
    this._wireA11y();
    this._initPrintTip();
    this._restore();
    this._syncInputs();
    this._render();            // 先把格线排出来，不必等字体
    this._loadLib();
  }

  /* ================= 设置 ================= */

  get SET_KEY() { return 'copybook:settings'; }

  _save() {
    try {
      localStorage.setItem(this.SET_KEY, JSON.stringify({ ...this.s, chars: this.charsInput.value }));
    } catch (e) { /* 隐私模式禁用存储时忽略 */ }
  }

  _restore() {
    const q = new URLSearchParams(location.search);
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(this.SET_KEY) || '{}') || {}; } catch (e) { /* ignore */ }

    if (q.get('s')) {
      try {
        const json = new TextDecoder().decode(Uint8Array.from(atob(q.get('s')), (c) => c.charCodeAt(0)));
        Object.assign(this.s, JSON.parse(json));
      } catch (e) { /* 链接里的设置坏了就用本地的 */ }
    } else {
      Object.assign(this.s, saved);
    }
    const chars = q.get('chars') || saved.chars || this.DEFAULTS.chars;
    this.charsInput.value = chars;
    this.s.chars = chars;
    this._linkFont = q.get('font') || '';
  }

  _set(key, val) {
    this.s[key] = val;
    this._syncInputs();
    this._save();
    this._scheduleRender();
  }

  /** 把所有控件刷成当前设置：分段按钮的高亮、颜色框、滑块读数 */
  _syncInputs() {
    const s = this.s;
    document.querySelectorAll('[data-set]').forEach((el) => {
      const key = el.dataset.set;
      if (el.tagName === 'BUTTON') {
        const on = s[key] === el.dataset.val;
        el.classList.toggle('is-active', on);
        el.setAttribute('aria-pressed', on ? 'true' : 'false');
      } else if (el.type === 'checkbox') {
        el.checked = !!s[key];
      } else if (el.type === 'range' || el.type === 'color' || el.type === 'text') {
        if (document.activeElement !== el || el.type !== 'text') el.value = s[key];
      } else if (el.tagName === 'SELECT') {
        el.value = s[key];
      }
    });
    const label = (k) => ({ cols: `${s.cols} 格`, margin: `${s.margin} mm`, model: `${s.model} 个`, trace: `${s.trace} 个`,
      blank: `${this._split(s.model, s.trace, s.blank).b} 个`, traceAlpha: `${s.traceAlpha} %`, rows: `${s.rows} 行`, blankRows: `${s.blankRows} 行` }[k]);
    document.querySelectorAll('[data-val-for]').forEach((el) => {
      const t = label(el.dataset.valFor);
      if (t) el.textContent = t;
    });
    const sp = this._split(s.model, s.trace, s.blank);
    this.formula.textContent = `每行 ${s.cols} 格 = 范字 ${sp.m} + 描红 ${sp.t} + 空白 ${sp.b}`;
    if (this.resetHint) {
      this.resetHint.textContent = `当前 ${s.paper} ${s.orient === 'landscape' ? '横向' : '纵向'} · ${GRID_NAME[s.grid] || ''} · 每行 ${s.cols} 格`;
    }
  }

  /** 场景预设：把整套版式一次换掉，文字不动（数字练习会顺手填上 0-9） */
  _applyScene(name, btn) {
    const sc = this.SCENES[name];
    if (!sc) return;
    Object.assign(this.s, sc.s);
    if (sc.chars) {
      this.charsInput.value = sc.chars;
      this.s.chars = sc.chars;
    }
    this._syncInputs();
    this._countChars();
    this._save();
    this._render();
    if (btn) {
      btn.classList.add('is-flash');
      setTimeout(() => btn.classList.remove('is-flash'), 620);
    }
    this.toast(`已套用「${sc.label}」版式，还可以继续微调`);
  }

  /** 退回默认设置，练习的文字保留 */
  _reset() {
    const keepChars = this.charsInput.value;
    this.s = { ...this.DEFAULTS, chars: keepChars };
    try { localStorage.removeItem(this.SET_KEY); } catch (e) { /* ignore */ }
    this.charsInput.value = keepChars;
    this._syncInputs();
    this._countChars();
    this._save();
    this._render();
    this.toast('已恢复默认设置，练习的文字保留');
  }

  /** label 与控件关联、滑块补无障碍名称 —— 读屏和键盘 Tab 才说得清这一项是什么 */
  _wireA11y() {
    document.querySelectorAll('[data-set]').forEach((el) => {
      const key = el.dataset.set;
      if (!el.id) el.id = `cb-set-${key}`;
      const prev = el.previousElementSibling;
      if (prev && prev.tagName === 'LABEL' && !prev.hasAttribute('for')) prev.setAttribute('for', el.id);
      if (!el.hasAttribute('aria-label') && el.title) el.setAttribute('aria-label', el.title);
    });
    document.querySelectorAll('input[type="range"][data-set]').forEach((el) => {
      if (el.hasAttribute('aria-label')) return;
      const prev = el.previousElementSibling;
      const name = prev ? (prev.textContent || '').trim() : '';
      if (name) el.setAttribute('aria-label', name);
    });
    document.querySelectorAll('.cb-seg').forEach((g) => {
      if (!g.getAttribute('role')) g.setAttribute('role', 'group');
    });
    this.charsInput.setAttribute('aria-label', '要练习的字');
  }

  _initPrintTip() {
    let off = false;
    try { off = localStorage.getItem('copybook:print-tip') === 'off'; } catch (e) { /* ignore */ }
    this.printTip.hidden = off;
  }

  _dismissPrintTip() {
    this.printTip.hidden = true;
    try { localStorage.setItem('copybook:print-tip', 'off'); } catch (e) { /* ignore */ }
  }

  _bindEvents() {
    document.querySelectorAll('[data-set]').forEach((el) => {
      const key = el.dataset.set;
      const read = () => {
        if (el.type === 'checkbox') return el.checked;
        if (el.type === 'range') return Number(el.value);
        return el.value;
      };
      const ev = el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input';
      if (el.tagName === 'BUTTON') {
        el.addEventListener('click', () => this._set(key, el.dataset.val));
        return;
      }
      el.addEventListener(ev, () => {
        if (el.type === 'range') { this._set(key, Number(el.value)); return; }
        this._set(key, read());
      });
    });

    this.charsInput.addEventListener('input', () => {
      this._countChars();
      this._scheduleRender();
    });
    document.getElementById('presets').addEventListener('click', (e) => {
      const b = e.target.closest('[data-preset]');
      if (!b) return;
      this.charsInput.value = this.PRESETS[b.dataset.preset];
      this._countChars();
      this._save();
      this._scheduleRender();
    });

    this.pickBtn.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files && this.fileInput.files[0];
      if (f) this.loadFile(f);
      this.fileInput.value = '';
    });

    // 把字体文件直接拖到页面上也能加载
    ['dragover', 'drop'].forEach((t) => document.addEventListener(t, (e) => {
      if (t === 'dragover') { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); return; }
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) { e.preventDefault(); this.loadFile(f); }
    }));

    this.libSelect.addEventListener('change', () => {
      const entry = this.libData && this.libData.fonts.find((f) => f.path === this.libSelect.value);
      if (entry) this.loadBuiltin(entry);
    });
    this.localFontBtn.addEventListener('click', () => this._openLocalFonts());
    this.localFontClose.addEventListener('click', () => { this.localFontModal.hidden = true; });
    this.localFontModal.querySelector('[data-close-local]').addEventListener('click', () => { this.localFontModal.hidden = true; });
    this.localFontList.addEventListener('click', (e) => {
      const b = e.target.closest('.local-item');
      if (b) this._useLocalFont(b.dataset.ps);
    });
    this.localFontSearch.addEventListener('input', () => this._renderLocalFonts());
    this.localFontFilters.addEventListener('click', (e) => {
      const b = e.target.closest('.lf-chip');
      if (!b) return;
      this._localFilter = b.dataset.f;
      this._renderLocalFonts();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.localFontModal.hidden) this.localFontModal.hidden = true;
    });

    this.printBtn.addEventListener('click', () => this.print());
    this.pngBtn.addEventListener('click', () => this.exportPng());
    this.downloadBtn.addEventListener('click', () => this.download());
    this.copyLinkBtn.addEventListener('click', () => this.copyLink());

    document.getElementById('scenes').addEventListener('click', (e) => {
      const b = e.target.closest('[data-scene]');
      if (!b) return;
      this._applyScene(b.dataset.scene, b);
    });
    this.resetBtn.addEventListener('click', () => this._reset());
    this.printTipClose.addEventListener('click', () => this._dismissPrintTip());

    window.addEventListener('resize', () => this._fit());
    this.frame.addEventListener('load', () => this._fit());
  }

  /* ================= 字体 ================= */

  async _loadLib() {
    try {
      const res = await fetch('./fonts/fonts.json');
      if (!res.ok) throw new Error(String(res.status));
      this.libData = await res.json();
    } catch (e) {
      return;   // file:// 下取不到清单：内置字体区块保持隐藏，仍可用本机字体或打开文件
    }
    const cats = (this.libData.categories || [])
      .map((c) => ({ ...c, fonts: this.libData.fonts.filter((f) => f.cat === c.key) }))
      .filter((c) => c.fonts.length);
    this.libSelect.innerHTML = '<option value="">选择一款内置字体…</option>' + cats.map((c) =>
      `<optgroup label="${c.label}（${c.fonts.length}）">${c.fonts.map((f) =>
        `<option value="${this._esc(f.path)}">${this._esc(f.name)} · ${f.chars.toLocaleString('en-US')} 字</option>`).join('')}</optgroup>`).join('');
    this.libSelect.hidden = false;

    // 优先用链接里带来的字体，其次上次用过的那款（与字形查看器共用同一份记忆）
    let want = this._linkFont;
    if (!want) {
      try { want = localStorage.getItem('copybook:last-font') || localStorage.getItem('fontviewer:last-font') || ''; } catch (e) { /* ignore */ }
    }
    const entry = this.libData.fonts.find((f) => f.path === want || f.file === want || f.name === want);
    if (entry) {
      this.libSelect.value = entry.path;
      this.loadBuiltin(entry);
    }
  }

  async loadBuiltin(entry) {
    if (this.loading) { this.toast('正在加载另一款字体，请稍候'); return; }
    if (this.activeFontPath === entry.path && this.font) { this.toast(`「${entry.name}」已经加载`); return; }
    this.loading = true;
    this.libSelect.disabled = true;
    this._setFontState('', '加载中 0%');
    try {
      const buffer = await this._fetchBuffer(entry.path, (r) => this._setFontState('', `加载中 ${Math.round(r * 100)}%`));
      const ok = this._applyFont(buffer, { label: entry.name, sub: `${entry.file} · ${this._size(entry.size)}` });
      if (ok) {
        this.activeFontPath = entry.path;
        try { localStorage.setItem('copybook:last-font', entry.path); } catch (e) { /* ignore */ }
        this._setFontState('is-done', `已加载 · ${this._size(entry.size)}`);
      } else {
        this._setFontState('is-error', '解析失败');
      }
    } catch (err) {
      this.toast(`字体下载失败：${err.message}`, true);
      this._setFontState('is-error', '下载失败');
    } finally {
      this.loading = false;
      this.libSelect.disabled = false;
      this.libSelect.value = this.activeFontPath;
    }
  }

  async loadFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!['ttf', 'otf', 'woff', 'ttc', 'otc'].includes(ext)) {
      this.toast(ext === 'woff2' ? 'woff2 需要 brotli 解码，请另存为 ttf / otf / woff' : `不支持的文件类型：.${ext}`, true);
      return;
    }
    if (this.loading) { this.toast('正在加载另一款字体，请稍候'); return; }
    this.loading = true;
    this._setFontState('', '解析中…');
    try {
      let buffer = await file.arrayBuffer();
      const ttc = this.tools._unwrapTtc(buffer, file.name);
      if (ttc) {
        buffer = ttc.buffer;
        this.toast(`TTC 字体集合：取第 ${ttc.index + 1}/${ttc.total} 个字面${ttc.name ? `「${ttc.name}」` : ''}`);
      }
      const ok = this._applyFont(buffer, { label: ttc && ttc.name ? ttc.name : file.name.replace(/\.[^.]+$/, ''), sub: `${file.name} · ${this._size(file.size)}` });
      if (ok) {
        this.activeFontPath = '';
        this.libSelect.value = '';
        this._setFontState('is-done', `已加载 · ${this._size(file.size)}`);
      } else {
        this._setFontState('is-error', '解析失败');
      }
    } catch (err) {
      this.toast(`读取字体失败：${err.message}`, true);
      this._setFontState('is-error', '读取失败');
    } finally {
      this.loading = false;
    }
  }

  _applyFont(buffer, meta) {
    let font;
    try {
      font = opentype.parse(buffer);
    } catch (err) {
      this.toast(`解析失败：${err.message}`, true);
      return false;
    }
    const cps = Object.keys(font.tables.cmap.glyphIndexMap || {});
    if (!cps.length) {
      this.toast('该字体没有可用的字符映射（cmap 为空）', true);
      return false;
    }
    this.font = font;
    this.cmap = font.tables.cmap.glyphIndexMap;
    this.fontLabel = meta.label;
    this.fontSub = meta.sub;
    this._pathCache.clear();

    this.fontCur.hidden = false;
    this.fontCurName.textContent = this.fontLabel || '未命名字体';
    this.fontCurSub.textContent = `${this.fontSub} · ${cps.length.toLocaleString('en-US')} 个字符`;
    this._renderSample();
    this.toast(`已加载「${this.fontLabel}」：${cps.length.toLocaleString('en-US')} 个字符`);
    this._scheduleRender();
    return true;
  }

  /** 侧栏里的「永」字样张：直接用字形路径画，看得出是不是想要的字体 */
  _renderSample() {
    const gid = this.cmap['永'.codePointAt(0)];
    const d = gid !== undefined ? this._pathD(gid) : '';
    this.fontSample.innerHTML = d
      ? `<svg viewBox="0 0 100 100"><path d="${d}" fill="#1b1f27"/></svg>`
      : '<span style="font-size:12px;color:#98a1b0">无</span>';
  }

  _setFontState(cls, text) {
    this.fontState.className = `cb-font-state ${cls}`;
    this.fontState.textContent = text;
  }

  async _fetchBuffer(path, onProgress) {
    const res = await fetch(new URL(path, location.href).href);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || !total || !onProgress) return res.arrayBuffer();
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
    let off = 0;
    chunks.forEach((c) => { out.set(c, off); off += c.length; });
    return out.buffer;
  }

  /* ================= 本机字体 ================= */

  async _openLocalFonts() {
    this.localFontModal.hidden = false;
    this.localFontSearch.value = '';
    if (typeof window.queryLocalFonts !== 'function') {
      this.localFontSearchWrap.hidden = true;
      this.localFontSub.textContent = '当前浏览器不支持读取本机字体';
      this.localFontList.innerHTML = '<div class="sec-empty">本机字体枚举依赖 Local Font Access API，目前 Chrome / Edge 103+ 支持，' +
        'Safari、Firefox 尚未实现。可以用「打开字体文件」直接选一个字体文件，效果完全一样。</div>';
      return;
    }
    if (this._localFonts) { this.localFontSearchWrap.hidden = false; this._renderLocalFonts(); this._resolveLocalNames(); return; }

    this.localFontSearchWrap.hidden = true;
    this.localFontSub.textContent = '等待浏览器授权…';
    this.localFontList.innerHTML = '<div class="sec-empty">首次读取会弹出一次授权提示，允许后开始枚举。字体清单只留在本机内存，不会上传。</div>';
    try {
      const list = await window.queryLocalFonts();
      this._localFonts = list.slice().sort((a, b) => (a.family || '').localeCompare(b.family || '', 'zh-Hans-CN') || (a.style || '').localeCompare(b.style || ''));
      this.localFontSearchWrap.hidden = false;
      this._renderLocalFonts();
      this._resolveLocalNames();
    } catch (err) {
      this.localFontSub.textContent = '没有读取到本机字体';
      const msg = err && err.name === 'NotAllowedError'
        ? '授权被拒绝。刷新页面后重新点「本机字体」可以再问一次；也可以用「打开字体文件」。'
        : `读取失败：${err && err.message ? err.message : err}`;
      this.localFontList.innerHTML = `<div class="sec-empty">${this._esc(msg)}</div>`;
    }
  }

  _localName(f) {
    return (f._meta && f._meta.zh) || f.family || f.fullName || f.postscriptName || '';
  }
  _localSub(f) {
    const zh = f._meta && f._meta.zh;
    const en = (f._meta && f._meta.en) || f.family || '';
    return zh && en && zh !== en ? en : (f.postscriptName || '');
  }
  _isCjk(f) {
    if (f._meta && f._meta.cjk) return true;
    return /[\u3400-\u9FFF]/.test(`${this._localName(f)} ${f.family || ''}`);
  }

  _renderLocalFonts() {
    const all = this._localFonts || [];
    const q = (this.localFontSearch.value || '').trim().toLowerCase();
    const f2 = this._localFilter;
    const cn = all.filter((f) => this._isCjk(f)).length;
    const typed = all.filter((f) => f2 === 'all' || (f2 === 'cn' ? this._isCjk(f) : !this._isCjk(f)));
    const hit = (q ? typed.filter((f) => `${this._localName(f)} ${this._localSub(f)} ${f.family || ''} ${f.fullName || ''} ${f.postscriptName || ''} ${f.style || ''}`.toLowerCase().includes(q)) : typed)
      .sort((a, b) => this._localName(a).localeCompare(this._localName(b), 'zh-Hans-CN') || (a.style || '').localeCompare(b.style || ''));

    this.localFontSub.textContent =
      `已安装 ${all.length} 个 · 中文 ${cn} · 英文 ${all.length - cn}` +
      ((q || f2 !== 'all') ? ` · 当前 ${hit.length} 个` : '') +
      (hit.length > 300 ? ' · 只列前 300 个，输入关键字缩小范围' : '') +
      (this._localResolving ? ' · 正在读取中文名…' : '');
    this.localFontFilters.querySelectorAll('.lf-chip').forEach((b) => {
      const k = b.dataset.f;
      b.textContent = `${{ all: '全部', cn: '中文字体', en: '英文字体' }[k]} ${k === 'cn' ? cn : k === 'en' ? all.length - cn : all.length}`;
      b.classList.toggle('is-active', k === f2);
    });

    if (!hit.length) {
      this.localFontList.innerHTML = '<div class="sec-empty">没有匹配的字体，换个关键字或切回「全部」。</div>';
      return;
    }
    this._localList = hit.slice(0, 300);
    this.localFontList.innerHTML = this._localList.map((f) => {
      const name = this._localName(f);
      const sub = this._localSub(f);
      return `<button class="local-item" type="button" data-ps="${this._esc(f.postscriptName || '')}">` +
        `<span class="lf-name">${this._esc(name)}</span>` +
        (f.style ? `<span class="lf-style">${this._esc(f.style)}</span>` : '') +
        `<span class="lf-ps" title="${this._esc(f.postscriptName || '')}">${this._esc(sub)}</span></button>`;
    }).join('');
  }

  /** 中文名要读字体文件里的 name 表才知道，分批补齐，不阻塞列表先出来 */
  async _resolveLocalNames() {
    if (this._localResolving) return;
    const list = (this._localFonts || []).filter((f) => !f._meta);
    if (!list.length) return;
    this._localResolving = true;
    const BATCH = 12;
    for (let i = 0; i < list.length; i += BATCH) {
      await Promise.all(list.slice(i, i + BATCH).map(async (f) => {
        try { f._meta = await this.tools._readFontMeta(f); }
        catch (e) { f._meta = { zh: '', en: f.family || '', cjk: false }; }
      }));
      await new Promise((r) => setTimeout(r, 0));
    }
    this._localResolving = false;
    if (!this.localFontModal.hidden) this._renderLocalFonts();
  }

  async _useLocalFont(ps) {
    const entry = (this._localList || []).find((f) => f.postscriptName === ps);
    if (!entry) return;
    this.toast(`正在读取「${this._localName(entry)}」…`);
    try {
      const blob = await entry.blob();
      const type = (blob.type || '').toLowerCase();
      const map = { 'font/ttf': 'ttf', 'font/otf': 'otf', 'font/woff': 'woff', 'font/collection': 'ttc' };
      const ext = map[type] || (/\.(otf|otc)$/i.test(entry.postscriptName || '') ? 'otf' : 'ttf');
      const file = new File([blob], `${entry.postscriptName || entry.fullName}.${ext}`, { type: blob.type || 'font/ttf' });
      this.localFontModal.hidden = true;
      await this.loadFile(file);
      if (this.font && this.activeFontPath === '') {
        this.fontLabel = this._localName(entry);
        this.fontCurName.textContent = this.fontLabel;
      }
    } catch (err) {
      this.toast(`读取字体失败：${err && err.message ? err.message : err}`, true);
    }
  }

  /* ================= 字帖内容 ================= */

  /** 输入的文字 → 去重后的码点列表；空格与换行只当分隔符，标点按 punctMode 处理 */
  _chars() {
    const keepPunct = this.s.punctMode !== 'drop';
    const seen = new Set();
    const out = [];
    for (const ch of this.charsInput.value) {
      if (/\s/.test(ch)) continue;
      const cp = ch.codePointAt(0);
      if (PUNCT_RE.test(ch)) {
        // 标点不做去重：一首诗里两个逗号就是该占两个格子
        if (keepPunct) out.push({ ch, cp, punct: true });
        continue;
      }
      if (seen.has(cp)) continue;
      seen.add(cp);
      out.push({ ch, cp });
    }
    return out;
  }

  _countChars() {
    const list = this._chars();
    const punct = list.filter((c) => c.punct).length;
    const miss = list.filter((c) => this._isMissing(c.cp)).length;
    this.charCount.innerHTML = `共 <b>${list.length}</b> 个字` +
      (punct ? `（含 <b>${punct}</b> 个标点）` : '') +
      (miss ? ` · 其中 <b>${miss}</b> 个字体没有` : '');
  }

  /** 一行里范字 / 描红 / 空格各几格，总数不够或超了都按每行格数裁齐 */
  _split(model, trace, blank, cols) {
    const n = cols || this.s.cols;
    const m = Math.min(model, n);
    const t = Math.min(trace, n - m);
    return { m, t, b: Math.max(0, n - m - t) };
  }

  /** 递进式：同一字的后续行逐步撤掉范字与描红，把格子让给独立临写 */
  _rowSplit(k, n) {
    const s = this.s;
    if (!s.progressive || k === 0) return this._split(s.model, s.trace, s.blank);
    const m = k === 1 && n > 2 ? Math.min(s.model, 1) : 0;
    const t = Math.round(s.trace * (1 - k / n));
    return this._split(m, t, s.blank);
  }

  /** 把一行拆成「范字 / 描红 / 空白」三种格子的数量，供模板直接使用 */
  _rowCells(sp) {
    return { model: sp.m, trace: sp.t, blank: sp.b };
  }

  /** 这个码点在本字体里有没有可画的轮廓（没有字体时一律不算缺） */
  _isMissing(cp) {
    if (!this.font) return false;
    const gid = this.cmap && this.cmap[cp];
    return gid === undefined || !this._pathD(gid);
  }

  /** 把设置展开成行列表，再按纸张高度分页 */
  _layout() {
    const s = this.s;
    let chars = this._chars();
    // 「跳过不排」时，缺字的直接不进版面，后面的字顶上来
    if (s.missingMode === 'skip') chars = chars.filter((c) => !this._isMissing(c.cp));
    const rows = [];
    chars.forEach((c) => {
      const gid = this.cmap && this.cmap[c.cp];
      const missing = this._isMissing(c.cp);
      // 标点占一格就够：只出一遍，不跟着「每字练习几行」重复
      const lines = c.punct && s.punctMode === 'model' ? 1 : s.rows;
      for (let k = 0; k < lines; k++) {
        const sp = c.punct && s.punctMode === 'model'
          ? this._split(1, 0, 0, s.cols)
          : this._rowSplit(k, s.rows);
        const cap = !c.punct && (s.caption === 'every' || (s.caption === 'first' && k === 0));
        rows.push({ ...c, gid, missing, ...this._rowCells(sp), cap });
      }
      for (let j = 0; j < s.blankRows; j++) rows.push({ ch: '', cp: 0, model: 0, trace: 0, blank: s.cols, cap: false, spacer: true });
    });

    const [pw, ph] = this.PAPER[s.paper];
    const W = s.orient === 'landscape' ? ph : pw;
    const H = s.orient === 'landscape' ? pw : ph;
    const m = s.margin;
    const gap = 1.6;
    const rowGap = 3.2;
    const capMm = s.caption === 'none' ? 0 : 5.2;
    const headMm = (s.title ? 10 : 0) + (s.nameLine ? 7 : 0);
    const footMm = s.footer || s.pageNo ? 8 : 0;
    const contentW = W - 2 * m;
    const cellMm = Math.max(6, (contentW - (s.cols - 1) * gap) / s.cols);
    const availH = H - 2 * m - headMm - footMm;
    const rowMm = capMm + cellMm + rowGap;
    const perPage = Math.max(1, Math.floor((availH + rowGap) / rowMm));

    const pages = [];
    for (let i = 0; i < rows.length; i += perPage) pages.push(rows.slice(i, i + perPage));

    return { rows, pages, W, H, m, gap, rowGap, capMm, headMm, footMm, cellMm };
  }

  /* ---------- 字形路径 ---------- */

  /** gid → viewBox 100×100 内居中的 path；没有轮廓的字形返回空串 */
  _pathD(gid) {
    if (this._pathCache.has(gid)) return this._pathCache.get(gid);
    let d = '';
    try {
      const glyph = this.font.glyphs.get(gid);
      const cmds = glyph.path && glyph.path.commands;
      if (cmds && cmds.length) {
        const upm = this.font.unitsPerEm || 1000;
        const size = 80;
        const scale = size / upm;
        const adv = (glyph.advanceWidth || upm) * scale;
        const x = Math.max(1, (100 - adv) / 2);
        const y = (100 + size * 0.76) / 2;
        d = glyph.getPath(x, y, size).toPathData(2);
      }
    } catch (e) { /* ignore */ }
    this._pathCache.set(gid, d);
    return d;
  }

  /** 一格的 SVG：底框 + 格线 + 字；kind = model / trace / blank */
  _cell(row, kind) {
    const s = this.s;
    const line = s.lineColor;
    const dash = `stroke="${line}" stroke-width="0.7" stroke-dasharray="2.6 2.2" fill="none"`;
    let inner = '';
    if (s.grid !== 'fang') {
      inner += `<path d="M50 1V99M1 50H99" ${dash}/>`;
    }
    if (s.grid === 'mi') {
      inner += `<path d="M2.5 2.5 97.5 97.5M97.5 2.5 2.5 97.5" ${dash}/>`;
    }
    if (s.grid === 'hui') {
      inner += `<rect x="14" y="14" width="72" height="72" fill="none" stroke="${line}" stroke-width="0.9"/>`;
    }
    let glyph = '';
    if (kind !== 'blank' && this.font) {
      if (row.missing) {
        // 字体里没有这个字：按用户选的方式处理
        if (s.missingMode === 'system') {
          glyph = this._systemText(row.ch, kind);
        } else if (s.missingMode === 'mark') {
          glyph = '<rect x="20" y="20" width="60" height="60" fill="none" stroke="#c9ced9" stroke-width="0.8" stroke-dasharray="3 2.4"/>' +
            `<text x="50" y="57" text-anchor="middle" font-size="9" fill="#b3bacb" font-family="system-ui, sans-serif">字体未收录</text>`;
        }
        // blank：什么都不画，留一个空格让学生自己写
      } else {
        const d = row.gid !== undefined ? this._pathD(row.gid) : '';
        if (d) {
          glyph = kind === 'model'
            ? `<path d="${d}" fill="${s.modelColor}"/>`
            : `<path d="${d}" fill="${s.traceColor}" fill-opacity="${s.traceAlpha / 100}"/>`;
        }
      }
    }
    return `<div class="cell"><svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">` +
      `<rect x="0.6" y="0.6" width="98.8" height="98.8" fill="#fff" stroke="${line}" stroke-width="1.2"/>${inner}${glyph}</svg></div>`;
  }

  /** 缺字时用系统字体补一个字，字帖照样能描能临 */
  _systemText(ch, kind) {
    const s = this.s;
    const fill = kind === 'model' ? s.modelColor : s.traceColor;
    const opacity = kind === 'model' ? 1 : s.traceAlpha / 100;
    const fam = "'KaiTi', 'STKaiti', 'Kaiti SC', 'SimSun', 'Songti SC', 'Noto Serif CJK SC', serif";
    return `<text x="50" y="50" text-anchor="middle" dominant-baseline="central" font-size="72" ` +
      `fill="${fill}" fill-opacity="${opacity}" font-family="${fam}">${this._esc(ch)}</text>`;
  }

  _caption(row) {
    const s = this.s;
    const d = this.dict.get(row.cp);
    const parts = [];
    if (s.showPinyin && d && d.p) parts.push(this._esc(d.p));
    if (s.showRadical && d && d.r) parts.push(`部首 ${this._esc(d.r)}`);
    if (s.showStrokes && d && d.s) parts.push(`${this._esc(String(d.s))} 画`);
    const tag = !row.missing ? ''
      : s.missingMode === 'mark' ? '<span class="miss">字体未收录</span>'
        : s.missingMode === 'system' ? '<span class="miss">系统字体</span>' : '';
    return `<div class="cap"><b>${this._esc(row.ch)}</b>${tag}` +
      (parts.length ? `<span>${parts.join('　')}</span>` : '') + '</div>';
  }

  /* ---------- 组装整份字帖的 HTML ---------- */

  _buildSheet() {
    const s = this.s;
    const L = this._layout();
    const today = new Date();
    const dateStr = `${today.getFullYear()} 年 ${today.getMonth() + 1} 月 ${today.getDate()} 日`;
    const fontName = this.font ? this.fontLabel : '';
    const sizeDecl = `${s.paper} ${s.orient}`;

    const pagesHtml = L.pages.map((rows, pi) => {
      const body = rows.map((row) => {
        if (row.spacer) {
          return `<div class="row no-cap"><div class="cells">${Array.from({ length: row.blank }, () => this._cell(row, 'blank')).join('')}</div></div>`;
        }
        const cells = Array.from({ length: row.model }, () => this._cell(row, 'model')).join('') +
          Array.from({ length: row.trace }, () => this._cell(row, 'trace')).join('') +
          Array.from({ length: row.blank }, () => this._cell(row, 'blank')).join('');
        return `<div class="row${row.cap ? '' : ' no-cap'}">${row.cap ? this._caption(row) : ''}<div class="cells">${cells}</div></div>`;
      }).join('');

      const head = (s.title || s.nameLine)
        ? `<div class="hd">${s.title ? `<div class="hd-title">${this._esc(s.title)}</div>` : ''}
            ${s.nameLine ? '<div class="hd-meta"><span>姓名：<i></i></span><span>日期：<i></i></span><span>用时：<i></i></span></div>' : ''}</div>`
        : '';
      const foot = (s.footer || s.pageNo)
        ? `<div class="ft"><span>${s.footer ? `${this._esc(fontName)} · ${dateStr}` : ''}</span>${s.pageNo ? `<span>第 ${pi + 1} 页 / 共 ${L.pages.length} 页</span>` : ''}</div>`
        : '';
      return `<section class="page">${head}${body}${foot}</section>`;
    }).join('');

    return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${this._esc(s.title || '字帖')}</title>
<style>
  @page { size: ${sizeDecl}; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { color: #1b1f27; font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { position: relative; width: ${L.W}mm; height: ${L.H}mm; padding: ${L.m}mm; overflow: hidden; background: #fff;
          page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  @media screen { body { padding: 0; } .page { margin: 0 auto 6mm; box-shadow: 0 1px 10px rgba(20, 26, 40, 0.14); } }
  .hd { height: ${L.headMm}mm; margin-bottom: 3mm; }
  .hd-title { height: 10mm; line-height: 10mm; font-size: 5.4mm; font-weight: 650; text-align: center; letter-spacing: 1mm; }
  .hd-meta { height: 7mm; display: flex; justify-content: space-between; align-items: flex-end; padding: 0 6mm;
             font-size: 3.4mm; color: #616a78; }
  .hd-meta i { display: inline-block; width: 28mm; margin-left: 1.5mm; border-bottom: 0.3mm solid #98a1b0; }
  .row { display: flex; flex-direction: column; margin-bottom: ${L.rowGap}mm; break-inside: avoid; page-break-inside: avoid; }
  .row.no-cap { margin-top: ${L.capMm}mm; }
  .cap { height: ${L.capMm}mm; line-height: ${L.capMm}mm; font-size: 3.3mm; color: #616a78; }
  .cap b { margin-right: 4mm; font-size: 3.8mm; color: #1b1f27; }
  .cap .miss { margin-right: 4mm; color: #c2410c; font-size: 3mm; }
  .cells { display: grid; grid-template-columns: repeat(${s.cols}, 1fr); gap: ${L.gap}mm; }
  .cell { height: ${L.cellMm}mm; }
  .cell svg { display: block; width: 100%; height: 100%; }
  .ft { position: absolute; left: ${L.m}mm; right: ${L.m}mm; bottom: 4mm; height: 5mm; line-height: 5mm;
        display: flex; justify-content: space-between; font-size: 3mm; color: #98a1b0; }
</style></head>
<body>${pagesHtml || `<section class="page"><div class="hd"><div class="hd-title">还没有可排版的内容</div></div></section>`}</body></html>`;
  }

  /* ---------- 字典：拼音 / 部首 / 笔画 ---------- */

  _shard(cp) {
    const hi = (cp >> 8).toString(16).padStart(2, '0');
    if (!this._dictShards.has(hi)) {
      this._dictShards.set(hi, fetch(`${this._dictUrl}${hi}.json?v=${this._dictVer}`, { cache: 'force-cache' })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null));
    }
    return this._dictShards.get(hi);
  }

  async _lookup(cp) {
    const key = cp.toString(16).toUpperCase().padStart(4, '0');
    const shard = await this._shard(cp);
    let e = shard && shard[key];
    if (!e) {
      // 《新华字典》按简体收字，繁体、异体要通过别名表指回正字
      if (this._dictAlias === null) {
        this._dictAlias = await fetch(`${this._dictUrl}alias.json?v=${this._dictVer}`, { cache: 'force-cache' })
          .then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
      }
      const target = this._dictAlias && this._dictAlias[key];
      if (target) {
        const tshard = await this._shard(parseInt(target, 16));
        e = tshard && tshard[target];
      }
    }
    const out = e ? { p: e.p || '', r: e.r || '', s: e.s || '' } : null;
    this.dict.set(cp, out);
    return out;
  }

  /** 把还没查过字典的字补上，查到新内容就重排一次 */
  async _hydrateDict() {
    if (this.s.caption === 'none' || !(this.s.showPinyin || this.s.showRadical || this.s.showStrokes)) return;
    const todo = this._chars().filter((c) => !this.dict.has(c.cp) && !this._dictPending.has(c.cp));
    if (!todo.length) return;
    todo.forEach((c) => this._dictPending.add(c.cp));
    let fresh = false;
    await Promise.all(todo.map(async (c) => {
      try { if (await this._lookup(c.cp)) fresh = true; } catch (e) { /* ignore */ }
      this._dictPending.delete(c.cp);
    }));
    if (fresh) this._render();
  }

  /* ================= 渲染 / 输出 ================= */

  _scheduleRender() {
    clearTimeout(this._renderTimer);
    this._renderTimer = setTimeout(() => this._render(), 120);
  }

  _render() {
    this._countChars();
    const all = this._chars();
    const missing = all.filter((c) => this._isMissing(c.cp));

    if (!all.length) {
      this.frame.hidden = true;
      this.frame.srcdoc = '';
      this.emptyState.hidden = false;
      this.emptyState.innerHTML = '<div><b>输入要练习的字</b></div><div>左侧有千字文、百家姓等现成内容可以直接填入</div>';
      this.status.textContent = '还没有输入文字';
      this.printBtn.disabled = this.downloadBtn.disabled = true;
      this.missInfo.hidden = true;
      return;
    }

    // 字体没到位也先把格线画出来，字等字体到了再填进去
    const L = this._layout();
    const laid = this.s.missingMode === 'skip' ? all.length - missing.length : all.length;
    this.frame.hidden = false;
    this.emptyState.hidden = true;
    this.printBtn.disabled = this.downloadBtn.disabled = this.pngBtn.disabled = !this.font;
    this.status.innerHTML = `<b>${laid}</b> 字 · <b>${L.rows.length}</b> 行 · <b>${L.pages.length}</b> 页 · ${this.s.paper} ${this.s.orient === 'landscape' ? '横向' : '纵向'} · 每行 ${this.s.cols} 格` +
      (this.font ? '' : this.loading ? ' · 字体加载中，格线先预览' : ' · 未加载字体，目前只有格线');
    this.missInfo.hidden = !missing.length;
    if (missing.length) {
      const list = this._esc(missing.map((c) => c.ch).join(' '));
      const how = {
        mark: '保留格子并标灰框',
        system: '用系统字体补上，可以照常描红',
        blank: '只留空格，不画字',
        skip: '整字跳过，不排进字帖'
      }[this.s.missingMode];
      this.missInfo.innerHTML = `「${this._esc(this.fontLabel)}」缺 ${missing.length} 个字：${list} —— 已${how}。`;
    }
    this._lastHtml = this._buildSheet();
    this.frame.srcdoc = this._lastHtml;
    this._hydrateDict();
  }

  /** 预览用的 iframe 按容器宽度等比缩小；打印不受影响 */
  _fit() {
    const doc = this.frame.contentDocument;
    if (!doc) return;
    const s = this.s;
    const [pw, ph] = this.PAPER[s.paper];
    const Wmm = s.orient === 'landscape' ? ph : pw;
    const pagePx = (Wmm * 96) / 25.4;
    const box = this.frame.parentElement.clientWidth;
    const scale = Math.min(1, box / pagePx);
    this.frame.style.width = `${pagePx}px`;
    this.frame.style.zoom = scale;
    this.frame.style.height = `${Math.ceil(doc.documentElement.scrollHeight)}px`;
  }

  print() {
    if (!this._lastHtml) { this.toast('还没有可打印的字帖', true); return; }
    const win = this.frame.contentWindow;
    if (!win) return;
    if (!this.printTip.hidden) this.toast('打印窗口里把「边距」选无、取消「页眉和页脚」，格子才不会被缩小');
    win.focus();
    win.print();
  }

  download() {
    if (!this._lastHtml) return;
    const blob = new Blob([this._lastHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.s.title || '字帖'}-${this._safeName(this.fontLabel)}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    this.toast('字帖 HTML 已保存，双击打开即可打印');
  }

  /** 导出一张 PNG：单页就是一页，多页竖着拼成一张长图，方便发微信或交给打印店 */
  async exportPng() {
    if (!this._lastHtml) { this.toast('还没有可导出的字帖', true); return; }
    const L = this._layout();
    const pages = L.pages;
    if (!pages.length) { this.toast('还没有可导出的内容', true); return; }

    const gapMm = pages.length > 1 ? 6 : 0;
    const totalMm = pages.length * L.H + (pages.length - 1) * gapMm;
    await this._hydrateDict();                 // 标注数据可能还在路上，等它到齐再画
    let dpi = 200;                            // 200 dpi 打出来已经够清楚
    while ((totalMm / 25.4) * dpi > 14000 && dpi > 100) dpi -= 20;
    const k = dpi / 25.4;                      // 每毫米多少像素

    const cv = document.createElement('canvas');
    cv.width = Math.round(L.W * k);
    cv.height = Math.round(totalMm * k);
    const ctx = cv.getContext('2d');
    if (!ctx) { this.toast('这个浏览器画不了图，换个浏览器试试', true); return; }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);

    const dateStr = (() => {
      const t = new Date();
      return `${t.getFullYear()} 年 ${t.getMonth() + 1} 月 ${t.getDate()} 日`;
    })();

    pages.forEach((rows, pi) => {
      const oy = pi * (L.H + gapMm) * k;
      ctx.save();
      ctx.translate(0, oy);
      this._pngPage(ctx, L, rows, pi, pages.length, k, dateStr);
      ctx.restore();
      // 页与页之间给一道淡分隔，长图里能看出这是一页翻一页
      if (pages.length > 1) {
        ctx.fillStyle = '#e6e9f0';
        ctx.fillRect(0, oy + L.H * k, cv.width, gapMm * k);
      }
    });

    const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
    if (!blob) { this.toast('导出失败，换 Chrome / Edge 再试', true); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.s.title || '字帖'}-${this._safeName(this.fontLabel)}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    this.toast(pages.length > 1 ? `已导出 PNG，共 ${pages.length} 页拼成一张长图` : '已导出 PNG 图片');
  }

  /** 在 canvas 上重画一页：布局参数和网页版是同一份，所以位置不会漂 */
  _pngPage(ctx, L, rows, pi, total, k, dateStr) {
    const s = this.s;
    const px = (v) => v * k;
    let y = px(L.m);

    if (s.title || s.nameLine) {
      if (s.title) {
        ctx.fillStyle = '#1b1f27';
        ctx.font = `600 ${px(5.4)}px ${PNG_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.title, px(L.W / 2), y + px(5));
        y += px(10);
      }
      if (s.nameLine) {
        ctx.font = `${px(3.4)}px ${PNG_FONT}`;
        ctx.fillStyle = '#616a78';
        ctx.textBaseline = 'middle';
        const pad = px(6);
        const slot = (px(L.W) - pad * 2) / 3;
        ['姓名：', '日期：', '用时：'].forEach((t, i) => {
          const x = pad + slot * i;
          ctx.textAlign = 'left';
          ctx.fillText(t, x, y + px(4.4));
          const w = ctx.measureText(t).width;
          const lineW = Math.max(px(10), Math.min(px(28), slot - w - px(8)));
          ctx.strokeStyle = '#98a1b0';
          ctx.lineWidth = px(0.3);
          ctx.beginPath();
          ctx.moveTo(x + w + px(1.5), y + px(6.4));
          ctx.lineTo(x + w + px(1.5) + lineW, y + px(6.4));
          ctx.stroke();
        });
        y += px(7);
      }
      y += px(3);
    }

    const cellW = px(L.cellMm);
    const gapPx = px(L.gap);
    rows.forEach((row) => {
      if (row.cap) {
        this._pngCaption(ctx, row, px(L.m), y, px(L.capMm), k);
        y += px(L.capMm);
      } else {
        y += px(L.capMm);                     // 无标注的行靠上边距留白，跟网页版一致
      }
      const n = row.model + row.trace + row.blank;
      for (let i = 0; i < n; i++) {
        const kind = i < row.model ? 'model' : i < row.model + row.trace ? 'trace' : 'blank';
        this._pngCell(ctx, row, kind, px(L.m) + i * (cellW + gapPx), y, cellW, k);
      }
      y += cellW + px(L.rowGap);
    });

    if (s.footer || s.pageNo) {
      const fy = px(L.H) - px(6.5);
      ctx.font = `${px(3)}px ${PNG_FONT}`;
      ctx.fillStyle = '#98a1b0';
      ctx.textBaseline = 'middle';
      if (s.footer) {
        ctx.textAlign = 'left';
        ctx.fillText(`${this.fontLabel} · ${dateStr}`, px(L.m), fy);
      }
      if (s.pageNo) {
        ctx.textAlign = 'right';
        ctx.fillText(`第 ${pi + 1} 页 / 共 ${total} 页`, px(L.W - L.m), fy);
      }
    }
  }

  _pngCell(ctx, row, kind, x, y, size, k) {
    const s = this.s;
    const u = size / 100;                      // 和 SVG 一样按 100×100 的格子算
    ctx.save();
    ctx.translate(x, y);

    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = s.lineColor;
    ctx.lineWidth = 1.2 * u;
    ctx.strokeRect(0.6 * u, 0.6 * u, 98.8 * u, 98.8 * u);

    ctx.setLineDash([2.6 * u, 2.2 * u]);
    ctx.lineWidth = 0.7 * u;
    ctx.beginPath();
    if (s.grid !== 'fang') {
      ctx.moveTo(50 * u, 1 * u); ctx.lineTo(50 * u, 99 * u);
      ctx.moveTo(1 * u, 50 * u); ctx.lineTo(99 * u, 50 * u);
    }
    if (s.grid === 'mi') {
      ctx.moveTo(2.5 * u, 2.5 * u); ctx.lineTo(97.5 * u, 97.5 * u);
      ctx.moveTo(97.5 * u, 2.5 * u); ctx.lineTo(2.5 * u, 97.5 * u);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (s.grid === 'hui') {
      ctx.lineWidth = 0.9 * u;
      ctx.strokeRect(14 * u, 14 * u, 72 * u, 72 * u);
    }

    if (kind !== 'blank' && this.font) {
      if (row.missing) {
        if (s.missingMode === 'system') {
          ctx.fillStyle = kind === 'model' ? s.modelColor : s.traceColor;
          ctx.globalAlpha = kind === 'model' ? 1 : s.traceAlpha / 100;
          ctx.font = `${72 * u}px ${PNG_KAI}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(row.ch, 50 * u, 52 * u);
          ctx.globalAlpha = 1;
        } else if (s.missingMode === 'mark') {
          ctx.setLineDash([3 * u, 2.4 * u]);
          ctx.strokeStyle = '#c9ced9';
          ctx.lineWidth = 0.8 * u;
          ctx.strokeRect(20 * u, 20 * u, 60 * u, 60 * u);
          ctx.setLineDash([]);
          ctx.fillStyle = '#b3bacb';
          ctx.font = `${9 * u}px ${PNG_FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('字体未收录', 50 * u, 51 * u);
        }
      } else if (row.gid !== undefined) {
        const d = this._pathD(row.gid);
        if (d) {
          ctx.save();
          ctx.scale(u, u);
          ctx.fillStyle = kind === 'model' ? s.modelColor : s.traceColor;
          ctx.globalAlpha = kind === 'model' ? 1 : s.traceAlpha / 100;
          ctx.fill(new Path2D(d));
          ctx.restore();
        }
      }
    }
    ctx.restore();
  }

  _pngCaption(ctx, row, x, y, h, k) {
    const s = this.s;
    const d = this.dict.get(row.cp);
    const cy = y + h / 2;
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `600 ${3.8 * k}px ${PNG_FONT}`;
    ctx.fillStyle = '#1b1f27';
    ctx.fillText(row.ch, x, cy);
    let cx = x + ctx.measureText(row.ch).width + 4 * k;

    if (row.missing && (s.missingMode === 'mark' || s.missingMode === 'system')) {
      ctx.font = `${3 * k}px ${PNG_FONT}`;
      ctx.fillStyle = '#c2410c';
      const tag = s.missingMode === 'mark' ? '字体未收录' : '系统字体';
      ctx.fillText(tag, cx, cy);
      cx += ctx.measureText(tag).width + 4 * k;
    }

    const parts = [];
    if (s.showPinyin && d && d.p) parts.push(d.p);
    if (s.showRadical && d && d.r) parts.push(`部首 ${d.r}`);
    if (s.showStrokes && d && d.s) parts.push(`${d.s} 画`);
    if (parts.length) {
      ctx.font = `${3.3 * k}px ${PNG_FONT}`;
      ctx.fillStyle = '#616a78';
      ctx.fillText(parts.join('　'), cx, cy);
    }
    ctx.restore();
  }

  /** 链接里带上文字、内置字体和全部版式设置，别人打开就是同一份字帖 */
  copyLink() {
    const chars = this._chars().map((c) => c.ch).join('');
    if (!chars) { this.toast('先输入要练的字', true); return; }
    const q = new URLSearchParams({ chars });
    if (this.activeFontPath) q.set('font', this.activeFontPath);
    const { chars: _c, ...rest } = this.s;
    const json = JSON.stringify(rest);
    q.set('s', btoa(String.fromCharCode(...new TextEncoder().encode(json))));
    const url = `${location.origin}${location.pathname}?${q.toString()}`;
    const done = () => this.toast(this.activeFontPath ? '链接已复制，含文字、字体与版式设置' : '链接已复制；当前字体不是内置字体，对方打开后需自行选择字体');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(done).catch(() => this._fallbackCopy(url, done));
    } else {
      this._fallbackCopy(url, done);
    }
  }

  _fallbackCopy(text, cb) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
    ok ? cb() : this.toast('复制失败，请手动复制地址栏', true);
  }

  /* ================= 工具方法 ================= */

  _esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  _safeName(s) {
    return String(s || '字体').replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 40);
  }

  _size(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  toast(msg, isError) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.toggle('is-error', !!isError);
    this.toastEl.classList.add('is-show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.toastEl.classList.remove('is-show'), isError ? 3600 : 2200);
  }
}

window.copybookMaker = new CopybookMaker();
