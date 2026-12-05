/**
 * 字帖生成器 —— 配置与渲染
 *
 * 选一款字体 → 输入要练的字 → 配纸张、格线、范字/描红/空格比例 → 实时预览 → 打印或存 PDF。
 * 全部在浏览器内完成：字体只在本机内存里解析，文字与设置也不会上传。
 *
 * 字帖本体是一段自包含的 HTML（样式内联、字形是矢量 path），放进 iframe 里预览，
 * 打印时直接调 iframe 的 print()，所以预览所见就是打印所得；同一段 HTML 也能下载留存。
 *
 * TTC 拆面、本机字体读中文名、字典分片都在 core/ 下，和查看器共用同一份实现。
 */

import { unwrapTtc, readFontMeta } from '../font/fontkit.js';
import { DictStore } from '../core/dict.js';
import { escHtml, safeName, size, toast, fallbackCopy } from '../core/dom.js';
import { installPngExport, GRID_NAME } from './png.js';
import { SITE_ROOT } from '../core/paths.js';

/** 标点：CJK 与西文标点都算（～ 是符号类，单独补上） */
const PUNCT_RE = /[\p{P}～]/u;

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

    // 配色预设：一次换掉格线、范字、描红三处颜色和纸面底色。
    // 单个颜色框仍然可调，改过就不再跟着预设走（这里只负责「一键」）
    this.PALETTES = {
      plain: { label: '素白', bg: '#ffffff', line: '#d9a3a3', trace: '#e04b4b', model: '#1b1f27' },
      green: { label: '护眼绿', bg: '#eef6ec', line: '#a3bd97', trace: '#71975c', model: '#2a3527' },
      sepia: { label: '米黄', bg: '#fbf3e2', line: '#ccb187', trace: '#b8813f', model: '#463726' },
      ink: { label: '墨灰', bg: '#f4f6f8', line: '#b6c0ca', trace: '#8b97a4', model: '#1b1f27' }
    };

    // 每种格线的几何：ratio 是「格高 / 格宽」，gap 是横向缝（横线类格线要连成一整条，不留缝）
    this.GRID_META = {
      tian: { ratio: 1, gap: 1.6 },
      mi: { ratio: 1, gap: 1.6 },
      hui: { ratio: 1, gap: 1.6 },
      fang: { ratio: 1, gap: 1.6 },
      line: { ratio: 0.62, gap: 0 },
      four: { ratio: 0.5, gap: 0 },
      num: { ratio: 0.5, gap: 0 }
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
      },
      name: {
        label: '姓名帖',
        s: { paper: 'A4', orient: 'portrait', cols: 6, margin: 14, grid: 'tian', model: 1, trace: 2, blank: 3,
             traceAlpha: 18, rows: 3, blankRows: 1, progressive: true, caption: 'first', unit: 'word', dir: 'h',
             showPinyin: false, showRadical: false, showStrokes: false, missingMode: 'system',
             title: '姓名书写练习', nameLine: false, footer: true, pageNo: true, punctMode: 'drop' },
        chars: '张浩然\n李思远\n王雨桐'
      },
      wordlist: {
        label: '词表帖',
        s: { paper: 'A4', orient: 'portrait', cols: 8, margin: 12, grid: 'tian', model: 2, trace: 3, blank: 1,
             traceAlpha: 18, rows: 2, blankRows: 1, progressive: false, caption: 'first', unit: 'word', dir: 'h',
             showPinyin: true, showRadical: false, showStrokes: false, missingMode: 'system',
             title: '词语练习', nameLine: true, footer: true, pageNo: true, punctMode: 'drop' },
        chars: '春天 花朵 朋友 光明'
      },
      poemv: {
        label: '竖排古诗',
        s: { paper: 'A4', orient: 'portrait', cols: 8, margin: 16, grid: 'fang', model: 1, trace: 0, blank: 0,
             traceAlpha: 16, rows: 1, blankRows: 0, progressive: false, caption: 'none', dir: 'v', trad: true,
             showPinyin: false, showRadical: false, showStrokes: false,
             title: '', nameLine: false, footer: false, pageNo: false, punctMode: 'model' },
        chars: '春眠不觉晓处处闻啼鸟夜来风雨声花落知多少'
      },
      english: {
        label: '英语四线格',
        s: { paper: 'A4', orient: 'portrait', cols: 10, margin: 14, grid: 'four', model: 1, trace: 2, blank: 2,
             traceAlpha: 20, rows: 1, blankRows: 1, progressive: false, caption: 'none', unit: 'word', dir: 'h',
             showPinyin: false, showRadical: false, showStrokes: false, missingMode: 'system',
             title: 'English Writing', nameLine: true, footer: true, pageNo: true, punctMode: 'drop' },
        chars: 'apple banana'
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
      theme: 'plain',
      dir: 'h',
      unit: 'char',
      impose: 1,
      trad: false,
      signature: '',
      seal: '',
      qr: false,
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
    this._dictPending = new Set();   // 正在查的码点
    this._dictUrl = `${SITE_ROOT}data/dict/`;
    this._dictVer = '2';
    this.dictStore = new DictStore({ url: this._dictUrl, ver: this._dictVer });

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
    // 繁体对照表在 alias.json 里已经有了，拿到后若开着繁体就重排一次
    this._ensureTrad().then(() => { if (this.s.trad) this._render(); });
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
    if (key === 'theme') this._applyTheme(val);
    this._syncInputs();
    this._save();
    this._scheduleRender();
  }

  /** 套用配色预设：三处颜色一起换，纸面底色交给 _buildSheet */
  _applyTheme(name) {
    const p = this.PALETTES[name] || this.PALETTES.plain;
    this.s.lineColor = p.line;
    this.s.traceColor = p.trace;
    this.s.modelColor = p.model;
  }

  /** 当前这份字帖的分享地址：文字 + 字体 + 全部版式设置 */
  _shareUrl() {
    const chars = (this.charsInput.value || '').trim();
    if (!chars) return '';
    const q = new URLSearchParams({ chars });
    if (this.activeFontPath) q.set('font', this.activeFontPath);
    const { chars: _c, ...rest } = this.s;
    q.set('s', btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(rest)))));
    return `${location.origin}${location.pathname}?${q.toString()}`;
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
    // 竖排是按列走的，文案跟着换成「列」，免得看了对不上
    const per = s.dir === 'v' ? '每列' : '每行';
    this.formula.textContent = s.unit === 'word'
      ? `${per} ${s.cols} 格 · 每个词 ${s.rows} 遍（范字 / 描红 / 空格）`
      : `${per} ${s.cols} 格 = 范字 ${sp.m} + 描红 ${sp.t} + 空白 ${sp.b}`;
    if (this.resetHint) {
      this.resetHint.textContent = `当前 ${s.paper} ${s.orient === 'landscape' ? '横向' : '纵向'} · ${GRID_NAME[s.grid] || ''} · ${per} ${s.cols} 格`;
    }
  }

  /** 场景预设：把整套版式一次换掉，文字不动（数字练习会顺手填上 0-9） */
  _applyScene(name, btn) {
    const sc = this.SCENES[name];
    if (!sc) return;
    // 场景先回到「横排 · 单联 · 逐字」，再由场景自己的设置覆盖，
    // 否则上一套版式（竖排、联版）会残留下来，看着像没生效
    Object.assign(this.s, { dir: 'h', impose: 1, unit: 'char', trad: false }, sc.s);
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
    // 同一个页面被初始化两次（热更新、二次挂载）时，元素级监听会跟着 DOM 一起消失，
    // 但挂在 document / window 上的不会——所以整体只绑一次，卸载走 destroy()
    if (this._eventsBound) return;
    this._eventsBound = true;
    this._lifecycle = new AbortController();
    const { signal } = this._lifecycle;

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
    }, { signal }));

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
    }, { signal });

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

    window.addEventListener('resize', () => this._fit(), { signal });
    this.frame.addEventListener('load', () => this._fit());
  }

  /** 卸掉挂在 document / window 上的监听；页面重新初始化前调用，避免重复绑定 */
  destroy() {
    if (this._lifecycle) this._lifecycle.abort();
    this._lifecycle = null;
    this._eventsBound = false;
  }

  /* ================= 字体 ================= */

  async _loadLib() {
    try {
      const res = await fetch(`${SITE_ROOT}fonts/fonts.json`);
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
      const ttc = unwrapTtc(buffer, file.name);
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
        try { f._meta = await readFontMeta(f); }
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

  /** 简→繁：用 OpenCC 的 STCharacters 整理出的单字对照表（data/dict/s2t.json，Apache-2.0） */
  async _ensureTrad() {
    if (this._s2t) return this._s2t;
    this._s2t = new Map();
    try {
      const res = await fetch(`${this._dictUrl}s2t.json?v=2`, { cache: 'force-cache' });
      if (!res.ok) return this._s2t;
      const table = await res.json();
      Object.keys(table).forEach((s) => {
        const out = table[s];
        if (!out || out.length !== 1) return;
        this._s2t.set(s.codePointAt(0), out.codePointAt(0));
      });
    } catch (e) { /* 表拿不到就原样输出，不影响别的功能 */ }
    return this._s2t;
  }

  /** 简体转繁体（按需）；转换表还没到位时原样返回 */
  _trad(ch, cp) {
    if (!this.s.trad || !this._s2t) return { ch, cp };
    const t = this._s2t.get(cp);
    return t ? { ch: String.fromCodePoint(t), cp: t } : { ch, cp };
  }

  /** 输入框 → 字符列表；空格换行只当分隔符，标点按 punctMode 处理 */
  _chars() {
    const keepPunct = this.s.punctMode !== 'drop';
    const seen = new Set();
    const out = [];
    for (const ch of this.charsInput.value) {
      if (/\s/.test(ch)) continue;
      const cp0 = ch.codePointAt(0);
      if (PUNCT_RE.test(ch)) {
        // 标点不做去重：一首诗里两个逗号就是该占两个格子
        if (keepPunct) out.push({ ch, cp: cp0, punct: true });
        continue;
      }
      const c = this._trad(ch, cp0);
      if (seen.has(c.cp)) continue;
      seen.add(c.cp);
      out.push(c);
    }
    return out;
  }

  /** 词组模式：输入按空白 / 换行切成组（一个姓名、一个词语算一组） */
  _tokens() {
    return this.charsInput.value
      .split(/[\s\u3000]+/)
      .filter(Boolean)
      .map((tok) => {
        const list = [];
        for (const ch of tok) {
          if (PUNCT_RE.test(ch)) continue;
          list.push(this._trad(ch, ch.codePointAt(0)));
        }
        return list;
      })
      .filter((list) => list.length);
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

  /** 竖排的拆分：一格一个字往下走，空格就是「真空格」，不能像横排那样补齐整行 */
  _vSplit(k, n) {
    const s = this.s;
    let m = Math.min(s.model, s.cols);
    let t = Math.min(s.trace, Math.max(0, s.cols - m));
    if (s.progressive && k > 0) {
      m = k === 1 && n > 2 ? Math.min(m, 1) : 0;
      t = Math.round(t * (1 - k / n));
    }
    return { m, t, b: s.blank };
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
    const meta = this.GRID_META[s.grid] || this.GRID_META.tian;
    const rows = [];

    if (s.unit === 'word') {
      // 词组：一个词占一行，第 1 遍范字、第 2 遍描红（有描红格时），往后留空自己写
      this._tokens().forEach((list) => {
        // 一个词比一行格数还长时按行宽折开，别把后半截吞掉
        for (let i = 0; i < list.length; i += s.cols) {
          const take = list.slice(i, i + s.cols).map((c) => ({
            ...c, gid: this.cmap && this.cmap[c.cp], missing: this._isMissing(c.cp)
          }));
          const passes = Math.max(1, s.rows);
          for (let k = 0; k < passes; k++) {
            const kind = k === 0 ? 'model' : (k === 1 && s.trace > 0 ? 'trace' : 'blank');
            rows.push({ list: take, kind, word: take.map((c) => c.ch).join(''), cap: k === 0 && s.caption !== 'none' });
          }
          for (let j = 0; j < s.blankRows; j++) rows.push({ spacer: true, list: [], cap: false });
        }
      });
    } else {
      let chars = this._chars();
      // 「跳过不排」时，缺字的直接不进版面，后面的字顶上来
      if (s.missingMode === 'skip') chars = chars.filter((c) => !this._isMissing(c.cp));
      chars.forEach((c) => {
        const gid = this.cmap && this.cmap[c.cp];
        const missing = this._isMissing(c.cp);
        // 标点占一格就够：只出一遍，不跟着「每字练习几行」重复
        const lines = c.punct && s.punctMode === 'model' ? 1 : s.rows;
        for (let k = 0; k < lines; k++) {
          const sp = c.punct && s.punctMode === 'model'
            ? this._split(1, 0, 0, s.cols)
            : (s.dir === 'v' ? this._vSplit(k, s.rows) : this._rowSplit(k, s.rows));
          const cap = !c.punct && (s.caption === 'every' || (s.caption === 'first' && k === 0));
          rows.push({ ...c, gid, missing, ...this._rowCells(sp), cap });
        }
        for (let j = 0; j < s.blankRows; j++) rows.push({ ch: '', cp: 0, model: 0, trace: 0, blank: s.cols, cap: false, spacer: true });
      });
    }

    const [pw, ph] = this.PAPER[s.paper];
    const W = s.orient === 'landscape' ? ph : pw;
    const H = s.orient === 'landscape' ? pw : ph;
    const m = s.margin;
    const gap = meta.gap;
    const rowGap = 3.2;
    const capMm = s.caption === 'none' ? 0 : 5.2;
    const headMm = (s.title ? 10 : 0) + (s.signature ? 0 : 0) + (s.nameLine ? 7 : 0);
    const footMm = s.footer || s.pageNo ? 8 : 0;
    const contentW = W - 2 * m;
    const availH = H - 2 * m - headMm - footMm;

    // 多联拼版：一页切成 2 块（左右）或 4 块（四宫），每块自己排一整份
    const ncol = s.dir === 'v' ? 1 : (s.impose >= 2 ? 2 : 1);
    const nrow = s.dir === 'v' ? 1 : (s.impose === 4 ? 2 : 1);
    const cutGap = 4;                                   // 两联之间的空当，裁切线画在这里
    const subW = (contentW - (ncol - 1) * cutGap) / ncol;
    const subH = (availH - (nrow - 1) * cutGap) / nrow;
    const padIn = s.impose > 1 ? 3 : 0;                 // 联内再留一点空，裁完不至于贴边

    if (s.dir === 'v') {
      // 竖排：按书写顺序把格子自上而下灌满一列（满 s.cols 格换下一列），整页从右往左
      const side = Math.max(6, (subH - (s.cols - 1) * gap) / s.cols);
      const flow = [];
      rows.forEach((row) => {
        if (row.list) {
          row.list.forEach((it) => flow.push({ it, kind: row.kind }));
          return;
        }
        for (let i = 0; i < row.model; i++) flow.push({ it: row, kind: 'model' });
        for (let i = 0; i < row.trace; i++) flow.push({ it: row, kind: 'trace' });
        for (let i = 0; i < row.blank; i++) flow.push({ it: row, kind: 'blank' });
      });
      const columns = [];
      for (let i = 0; i < flow.length; i += s.cols) columns.push(flow.slice(i, i + s.cols));
      const perPage = Math.max(1, Math.floor((subW + gap) / (side + gap)));
      const pages = [];
      for (let i = 0; i < columns.length; i += perPage) pages.push(columns.slice(i, i + perPage));
      return { rows, columns, pages, W, H, m, gap, rowGap, capMm: 0, headMm, footMm,
        cellMm: side, cellH: side, cellW: side, mode: 'v', colW: side, perPage };
    }

    const cellMm = Math.max(6, (subW - 2 * padIn - (s.cols - 1) * gap) / s.cols);
    const cellH = cellMm * meta.ratio;
    const rowMm = capMm + cellH + rowGap;
    const perSub = Math.max(1, Math.floor((subH - 2 * padIn + rowGap) / rowMm));
    const perPage = perSub * ncol * nrow;

    const pages = [];
    for (let i = 0; i < rows.length; i += perPage) pages.push(rows.slice(i, i + perPage));

    return { rows, pages, W, H, m, gap, rowGap, capMm, headMm, footMm,
      cellMm, cellH, cellW: cellMm, mode: 'h', perSub, ncol, nrow, subW, subH, cutGap, padIn, availH, contentW };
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

  /** 一格的 SVG：底框 + 格线 + 字；kind = model / trace / blank
   *  横线本、四线三格、数字格不是正方形，viewBox 高度按 GRID_META.ratio 压扁 */
  _cell(item, kind) {
    const s = this.s;
    const line = s.lineColor;
    const meta = this.GRID_META[s.grid] || this.GRID_META.tian;
    const VH = 100 * meta.ratio;
    const dash = `stroke="${line}" stroke-width="0.7" stroke-dasharray="2.6 2.2" fill="none"`;
    let inner = '';
    if (s.grid === 'tian' || s.grid === 'mi' || s.grid === 'hui') {
      inner += `<path d="M50 1V99M1 50H99" ${dash}/>`;
    }
    if (s.grid === 'mi') {
      inner += `<path d="M2.5 2.5 97.5 97.5M97.5 2.5 2.5 97.5" ${dash}/>`;
    }
    if (s.grid === 'hui') {
      inner += `<rect x="14" y="14" width="72" height="72" fill="none" stroke="${line}" stroke-width="0.9"/>`;
    }
    // 三种非方格格线：横线贯通整行（gap = 0），左边不留边，右边跟下一格接上
    let frame = '';
    if (s.grid === 'line') {
      frame = `<path d="M0 ${VH - 1}H100" stroke="${line}" stroke-width="1.2"/>`;
    } else if (s.grid === 'four') {
      const q = VH / 3;
      frame = `<path d="M0 0.6H100M0 ${VH - 0.6}H100" stroke="${line}" stroke-width="1"/>` +
        `<path d="M0 ${q}H100M0 ${2 * q}H100" stroke="${line}" stroke-width="0.7" stroke-dasharray="2.6 2.2"/>`;
    } else if (s.grid === 'num') {
      frame = `<path d="M0 ${VH * 0.1}H100M0 ${VH * 0.9}H100" stroke="${line}" stroke-width="1"/>` +
        `<path d="M0 ${VH / 2}H100" stroke="${line}" stroke-width="0.7" stroke-dasharray="2.6 2.2"/>`;
    } else {
      frame = `<rect x="0.6" y="0.6" width="98.8" height="${VH - 1.2}" fill="#fff" stroke="${line}" stroke-width="1.2"/>`;
    }

    let glyph = this._glyphOf(item, kind);
    if (glyph && meta.ratio !== 1) {
      const f = (VH - 6) / 100;             // 顺着格高缩一遍，字不会被压扁
      glyph = `<g transform="translate(50 ${VH / 2}) scale(${f}) translate(-50 -50)">${glyph}</g>`;
    }

    const svg = `<svg viewBox="0 0 100 ${VH.toFixed(1)}" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none">` +
      `${frame}${inner}${glyph}</svg>`;
    const cellMm = this._L ? this._L.cellMm : 20;
    const h = `height:${(cellMm * meta.ratio).toFixed(2)}mm`;
    // 范字格点一下能跳到查看器的单字详情（只有内置字库的字体有稳定地址）
    const href = kind === 'model' ? this._viewerLink(item) : '';
    return href
      ? `<a class="cell is-link" href="${href}" target="_blank" rel="noopener" title="在字体查看器里看这个字" style="${h}">${svg}</a>`
      : `<div class="cell" style="${h}">${svg}</div>`;
  }

  /** 一格里的字：正常字形、缺字标记、系统字体兜底 */
  _glyphOf(item, kind) {
    const s = this.s;
    if (kind === 'blank' || !this.font || !item) return '';
    if (item.missing) {
      if (s.missingMode === 'system') return this._systemText(item.ch, kind);
      if (s.missingMode === 'mark') {
        return '<rect x="20" y="20" width="60" height="60" fill="none" stroke="#c9ced9" stroke-width="0.8" stroke-dasharray="3 2.4"/>' +
          `<text x="50" y="57" text-anchor="middle" font-size="9" fill="#b3bacb" font-family="system-ui, sans-serif">字体未收录</text>`;
      }
      return '';
    }
    const d = item.gid !== undefined ? this._pathD(item.gid) : '';
    if (!d) return '';
    return kind === 'model'
      ? `<path d="${d}" fill="${s.modelColor}"/>`
      : `<path d="${d}" fill="${s.traceColor}" fill-opacity="${s.traceAlpha / 100}"/>`;
  }

  /** 反向跳转：字帖 → 查看器的这个字 */
  _viewerLink(item) {
    if (!item || item.missing || !item.cp) return '';
    if (!this.activeFontPath) return '';                 // 本机字体对方打不开，不做链接
    const cp = item.cp;
    if (this.cmap && this.cmap[cp] === undefined) return '';
    const url = new URL('viewer.html', location.href);
    url.searchParams.set('font', this.activeFontPath);
    url.searchParams.set('char', String.fromCodePoint(cp));
    return url.href.replace(/&/g, '&amp;');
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
    // 词组帖：标注就是整个词，拼音逐字拼着不好看，这里只给词形
    if (row.word) return `<div class="cap"><b>${this._esc(row.word)}</b></div>`;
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
    this._L = L;
    const pal = this.PALETTES[s.theme] || this.PALETTES.plain;
    const bg = s.theme === 'plain' ? '#ffffff' : pal.bg;
    const today = new Date();
    const dateStr = `${today.getFullYear()} 年 ${today.getMonth() + 1} 月 ${today.getDate()} 日`;
    const fontName = this.font ? this.fontLabel : '';
    const sizeDecl = `${s.paper} ${s.orient}`;

    // 一行里的格子：词组模式用 row.list，单字模式用范字/描红/空白的格数
    const cellsOf = (row) => {
      if (row.list) return row.list.map((it) => this._cell(it, row.kind)).join('');
      return Array.from({ length: row.model }, () => this._cell(row, 'model')).join('') +
        Array.from({ length: row.trace }, () => this._cell(row, 'trace')).join('') +
        Array.from({ length: row.blank }, () => this._cell(row, 'blank')).join('');
    };

    const rowHtml = (row) => {
      const cap = row.cap ? this._caption(row) : '';
      return `<div class="row${row.cap ? '' : ' no-cap'}">${cap}<div class="cells">${cellsOf(row)}</div></div>`;
    };

    const head = (s.title || s.nameLine)
      ? `<div class="hd">${s.title ? `<div class="hd-title">${this._esc(s.title)}</div>` : ''}
          ${s.nameLine ? '<div class="hd-meta"><span>姓名：<i></i></span><span>日期：<i></i></span><span>用时：<i></i></span></div>' : ''}</div>`
      : '';

    const qr = s.qr ? this._qrHtml(14) : '';
    const foot = (s.footer || s.pageNo || qr)
      ? `<div class="ft"><span>${s.footer ? `${this._esc(fontName)} · ${dateStr}` : ''}</span>` +
        `${qr ? `<span class="ft-qr">${qr}<em>扫码打开在线版</em></span>` : ''}` +
        `${s.pageNo ? `<span>第 __P__ 页 / 共 __T__ 页</span>` : ''}</div>`
      : '';

    const pagesHtml = L.pages.map((pageRows, pi) => {
      let body = '';
      if (L.mode === 'v') {
        // 页面里的一列就是走完的 data 流，从右往左由 row-reverse 排
        const cols = pageRows.map((col) =>
          `<div class="vcol"><div class="vcells">${col.map((c) => this._cell(c.it, c.kind)).join('')}</div></div>`).join('');
        body = `<div class="vbody">${cols}${this._signHtml()}</div>`;
      } else if (L.ncol * L.nrow > 1) {
        // 联版：把这一页的行按联的顺序切开，每联自己排一份，中间留裁切线
        const subs = [];
        const slots = L.ncol * L.nrow;
        // 内容不满一页时按联数均分，免得前半页排满、后几联空着
        const per = Math.max(1, Math.min(L.perSub, Math.ceil(pageRows.length / slots)));
        for (let i = 0; i < slots; i++) {
          subs.push(pageRows.slice(i * per, (i + 1) * per));
        }
        body = `<div class="impose n${L.ncol}${L.nrow}" style="grid-template-columns:repeat(${L.ncol},1fr)">` +
          subs.map((g) => `<div class="sub">${g.map(rowHtml).join('')}</div>`).join('') +
          `<div class="cut cut-v"></div>${L.nrow > 1 ? '<div class="cut cut-h"></div>' : ''}</div>`;
      } else {
        body = pageRows.map(rowHtml).join('');
        // 横排的落款落在最后一页右下角，绝对定位，不占排版的格子
        if (pi === L.pages.length - 1) body += this._signHtml(true);
      }
      const f = foot.replace('__P__', pi + 1).replace('__T__', L.pages.length);
      return `<section class="page">${head}${body}${f}</section>`;
    }).join('');

    const isV = L.mode === 'v';
    const gridCss = isV
      ? `.vbody { display: flex; flex-direction: row-reverse; gap: ${L.gap}mm; align-items: flex-start;
                 height: ${(L.H - 2 * L.m - L.headMm - L.footMm).toFixed(2)}mm; }
         .vcol { width: ${L.cellMm.toFixed(2)}mm; }
         .vcells { display: flex; flex-direction: column; gap: ${L.gap}mm; }
         .sign { display: flex; flex-direction: column; align-items: center; justify-content: flex-end;
                 padding-bottom: ${(s.cols * 0.6).toFixed(1)}mm; gap: 3mm; }
         .sign-text { writing-mode: vertical-rl; font-size: 4mm; color: #1b1f27; letter-spacing: 1mm; }
         .seal { width: 11mm; height: 11mm; border: 0.7mm solid #c0392b; border-radius: 1mm; color: #c0392b;
                 font-size: 5mm; line-height: 9.4mm; text-align: center; font-weight: 700; }
         .row .cells { display: grid; grid-template-columns: repeat(${s.cols}, ${L.cellMm.toFixed(2)}mm); gap: ${L.gap}mm; }`
      : `.row .cells { display: grid; grid-template-columns: repeat(${s.cols}, ${L.cellMm.toFixed(2)}mm); gap: ${L.gap}mm; }`;

    return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${this._esc(s.title || '字帖')}</title>
<style>
  @page { size: ${sizeDecl}; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { color: #1b1f27; font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { position: relative; width: ${L.W}mm; height: ${L.H}mm; padding: ${L.m}mm; overflow: hidden; background: ${bg};
          page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  @media screen { body { padding: 0; } .page { margin: 0 auto 6mm; box-shadow: 0 1px 10px rgba(20, 26, 40, 0.14); }
                  /* 最后一页不留页间距，预览才不会被多顶出 6mm 空白 */
                  .page:last-child { margin-bottom: 0; } }
  /* 预览滚动条跟主页面统一：细圆头、轨道透明。两套写法按能力查询互斥，
     否则 Chromium 读到 scrollbar-width 就会忽略 ::-webkit-scrollbar */
  @supports not selector(::-webkit-scrollbar) {
    html { scrollbar-width: thin; scrollbar-color: rgba(27, 31, 39, 0.2) transparent; }
  }
  @supports selector(::-webkit-scrollbar) {
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
    ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
    ::-webkit-scrollbar-thumb { background-color: rgba(27, 31, 39, 0.2); border: 3px solid transparent;
                                border-radius: 999px; background-clip: content-box; min-height: 40px; }
    ::-webkit-scrollbar-thumb:hover { background-color: rgba(27, 31, 39, 0.38); }
  }
  .hd { height: ${L.headMm}mm; margin-bottom: 3mm; }
  /* 横排落款：钉在最后一页右下角，不占排版的格子 */
  .sign-h { position: absolute; left: ${L.m}mm; right: ${L.m}mm; bottom: ${(L.footMm + 2).toFixed(1)}mm;
            display: flex; justify-content: flex-end; align-items: center; gap: 3mm; }
  .sign-h .sign-text { font-size: 4.2mm; letter-spacing: 0.8mm; color: #1b1f27; }
  .sign-h .seal { width: 10mm; height: 10mm; border: 0.6mm solid #c0392b; border-radius: 1mm; color: #c0392b;
                  font-size: 4.6mm; line-height: 8.6mm; text-align: center; font-weight: 700; }
  .hd-title { height: 10mm; line-height: 10mm; font-size: 5.4mm; font-weight: 650; text-align: center; letter-spacing: 1mm; }
  .hd-meta { height: 7mm; display: flex; justify-content: space-between; align-items: flex-end; padding: 0 6mm;
             font-size: 3.4mm; color: #616a78; }
  .hd-meta i { display: inline-block; width: 28mm; margin-left: 1.5mm; border-bottom: 0.3mm solid #98a1b0; }
  .row { display: flex; flex-direction: column; margin-bottom: ${L.rowGap}mm; break-inside: avoid; page-break-inside: avoid; }
  .row.no-cap { margin-top: ${L.capMm}mm; }
  .cap { height: ${L.capMm}mm; line-height: ${L.capMm}mm; font-size: 3.3mm; color: #616a78; }
  .cap b { margin-right: 4mm; font-size: 3.8mm; color: #1b1f27; }
  .cap .miss { margin-right: 4mm; color: #c2410c; font-size: 3mm; }
  .cell { display: block; }
  .cell svg { display: block; width: 100%; height: 100%; }
  a.cell { text-decoration: none; }
  .impose { display: grid; align-content: start; column-gap: ${L.imposeGap || 4}mm; row-gap: ${L.imposeGap || 4}mm; position: relative; }
  .sub { padding: ${L.padIn || 0}mm; }
  .cut { position: absolute; border-color: #c9ced9; }
  .cut-v { top: -${L.m}mm; bottom: -${L.m}mm; left: 50%; border-left: 0.2mm dashed #c9ced9; }
  .cut-h { left: -${L.m}mm; right: -${L.m}mm; top: 50%; border-top: 0.2mm dashed #c9ced9; }
  .ft { position: absolute; left: ${L.m}mm; right: ${L.m}mm; bottom: 3mm; min-height: 5mm;
        display: flex; justify-content: space-between; align-items: flex-end; font-size: 3mm; color: #98a1b0; }
  .ft-qr { display: inline-flex; align-items: center; gap: 1.5mm; }
  .ft-qr svg { width: 14mm; height: 14mm; display: block; }
  .ft-qr em { font-style: normal; font-size: 2.6mm; }
  ${gridCss}
</style></head>
<body>${pagesHtml || `<section class="page"><div class="hd"><div class="hd-title">还没有可排版的内容</div></div></section>`}</body></html>`;
  }

  /** 落款与印章：竖排写在最末一列（最左），横排落在最后一页右下角；没有文字就不占位 */
  _signHtml(horizontal) {
    const s = this.s;
    if (!s.signature && !s.seal) return '';
    const text = s.signature ? `<div class="sign-text">${this._esc(s.signature)}</div>` : '';
    const seal = s.seal ? `<div class="seal">${this._esc(s.seal)}</div>` : '';
    return horizontal ? `<div class="sign-h">${text}${seal}</div>` : `<div class="sign">${text}${seal}</div>`;
  }

  /** 页脚二维码：指向当前这份字帖的在线版，手机扫一下就能打开
   *  整串设置塞进二维码会到 100+ 个模块，印出来扫不动；太长就只带文字和字体 */
  _qrHtml(mm) {
    try {
      const chars = (this.charsInput.value || '').trim();
      if (!chars) return '';
      if (!window.qrcode) {
        // 二维码库 55KB，只有这里用得上：首屏不下载，等第一版画完再补
        this._needQr = true;
        this._loadQr();
        return '';
      }
      // 只带文字（够长才带字体文件名）：整串设置塞进去要 100 多个模块，印出来扫不动
      const base = `${location.origin}${location.pathname}`;
      const fname = (this.activeFontPath || '').split('/').pop();
      // 直接写中文能少三倍字节（二维码是 UTF-8 字节模式，扫码照样进得去），
      // 模块数越少越好扫，所以先试「原样中文」，不行再退回百分号编码
      const variants = [];
      if (fname) variants.push(`${base}?chars=${chars}&font=${fname}`);
      variants.push(`${base}?chars=${chars}`);
      variants.push(`${base}?${new URLSearchParams({ chars }).toString()}`);

      for (const url of variants) {
        const qr = window.qrcode(0, 'L');
        qr.addData(url);
        qr.make();
        const n = qr.getModuleCount();
        if (n > 49) continue;                    // 模块太碎就换短一点的那版
        let d = '';
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
          }
        }
        return `<svg viewBox="0 0 ${n} ${n}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges">` +
          `<rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#1b1f27"/></svg>`;
      }
      return '';
    } catch (e) { return ''; }
  }

  /** 二维码库按需注入：UMD 包只能走 <script>，注入后挂在 window.qrcode 上 */
  _loadQr() {
    if (window.qrcode || this._qrPromise || this._qrFailed) return this._qrPromise;
    this._qrPromise = new Promise((resolve) => {
      const el = document.createElement('script');
      el.src = new URL('../vendor/qrcode.js', import.meta.url).href;
      el.onload = () => resolve(true);
      el.onerror = () => { this._qrFailed = true; this._qrPromise = null; resolve(false); };
      document.head.appendChild(el);
    }).then((ok) => {
      // 库到了补画一次，页脚二维码自己就会出现
      if (ok && this._needQr) this._scheduleRender();
      return ok;
    });
    return this._qrPromise;
  }

  /* ---------- 字典：拼音 / 部首 / 笔画 ---------- */

  _shard(cp) {
    return this.dictStore.shard(cp);
  }

  async _lookup(cp) {
    const hit = await this.dictStore.entry(cp);
    const out = hit ? { p: hit.entry.p || '', r: hit.entry.r || '', s: hit.entry.s || '' } : null;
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
    this.printBtn.disabled = this.downloadBtn.disabled = !this.font;
    // 竖排与联版的重画逻辑跟网格版式不是一套，图片导出先只支持横排单联
    this.pngBtn.disabled = !this.font || this.s.dir === 'v' || this.s.impose > 1;
    const modeNote = this.s.dir === 'v' ? ' · 竖排' : this.s.impose > 1 ? ` · ${this.s.impose} 联拼版` : '';
    this.status.innerHTML = `<b>${laid}</b> 字 · <b>${L.mode === 'v' ? (L.columns || []).length : L.rows.length}</b> ${this.s.dir === 'v' ? '列' : '行'} · <b>${L.pages.length}</b> 页 · ${this.s.paper} ${this.s.orient === 'landscape' ? '横向' : '纵向'} · 每${this.s.dir === 'v' ? '列' : '行'} ${this.s.cols} 格${modeNote}` +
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
    // iframe 自己的高度就是它的视口：上一次撑到 5 页的 4000px 还在，
    // scrollHeight 就永远不少于这个数，页数变少时高度再也降不回来。
    // 所以量之前先把高度归零，让它按内容重新算。
    this.frame.style.height = '0px';
    const docH = Math.max(
      doc.documentElement.scrollHeight,
      doc.body ? Math.ceil(doc.body.getBoundingClientRect().height) : 0
    );
    this.frame.style.height = `${Math.max(200, docH)}px`;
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

  /** 链接里带上文字、内置字体和全部版式设置，别人打开就是同一份字帖 */
  copyLink() {
    const url = this._shareUrl();
    if (!url) { this.toast('先输入要练的字', true); return; }
    const done = () => this.toast(this.activeFontPath ? '链接已复制，含文字、字体与版式设置' : '链接已复制；当前字体不是内置字体，对方打开后需自行选择字体');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(done).catch(() => this._fallbackCopy(url, done));
    } else {
      this._fallbackCopy(url, done);
    }
  }

  _fallbackCopy(text, cb) {
    fallbackCopy(text, cb, () => this.toast('复制失败，请手动复制地址栏', true));
  }

  /* ================= 工具方法 ================= */

  _esc(s) {
    return escHtml(s);
  }

  _safeName(s) {
    return safeName(s);
  }

  _size(bytes) {
    return size(bytes);
  }

  toast(msg, isError) {
    toast(this.toastEl, msg, isError, isError ? 3600 : 2200);
  }
}
installPngExport(CopybookMaker);

export { CopybookMaker };
