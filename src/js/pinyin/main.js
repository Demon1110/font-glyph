/**
 * 拼音排版页入口：配置绑定、字典查询、Canvas 页面生成与缩放、行级操作、打印 / 导出。
 * 排版与绘制在 sheet.js，这里只负责把数据准备好再喂给它。
 */

import { DictStore } from '../core/dict.js';
import { readJson, writeJson, readText, writeText } from '../core/storage.js';
import { installScrollHints } from '../core/scroll-hint.js';
import { listLocalFonts, saveLocalFont, removeLocalFont } from './local-fonts.js';
import {
  DEFAULTS, PRESETS, MM, parseLine, serializeLine, stripMarks,
  paginate, drawPage, lineAnchor, fontFamily,
} from './sheet.js?v=3';

const KEY_CFG = 'pinyin-layout:cfg';
const KEY_TEXT = 'pinyin-layout:text';
const K_SCREEN = 2; // 预览：每排版像素 2 位图像素（约 192 dpi）
const PRINT_DPI = 300; // 出图精度的兜底值，实际取 cfg.printDpi

const SAMPLE = `# 太上老君说常清静妙经

>> 老君曰：*大道无形*，*生育天地*；*大道无情*，*运行日月*；*大道无名*，*长{zhǎng}养万物*；*吾不知其名*，*强名曰道*。
>> *夫{fú}道者*：*有清有浊*，*有动有静*；*天清地浊*，*天动地静*；*男清女浊*，*男动女静*；*降{jiàng}本流末*，*而生万物*。
　　清者，*浊之源*；*动者*，*静之基*；*人能常清静*，*天地悉皆归*。
　　*夫人神好清*，*而心扰之*；*人心好静*，*而欲牵之*。*常能遣其欲*，*而心自静*；*澄{chéng}其心*，*而神自清*；*自然六欲不生*，*三毒消灭*。所以*不能*者，*为心未澄*，*欲未遣*也。
<< 清静经 · 节选`;

class PinyinMaker {
  constructor() {
    this.cfg = { ...DEFAULTS, ...readJson(KEY_CFG, {}), ...fromUrl() };
    this.dict = new DictStore();
    this.pyCache = new Map();
    this.lib = [];
    this.fontFaces = new Set(); // 已注入 document.fonts 的站内字体
    this._seq = 0;
    this._timer = 0;
    this._layout = null; // 最近一次 paginate 的结果
    this._family = '';
    this.k = K_SCREEN;

    this.pagesEl = document.getElementById('pages');
    this.stage = document.getElementById('stage');
    this.printCss = document.getElementById('printCss');
    this.textEl = document.getElementById('sourceText');
    this.statsEl = document.getElementById('stats');
    this.missEl = document.getElementById('miss');
    this.fontSel = document.getElementById('fontPick');
    this.mctx = document.createElement('canvas').getContext('2d');
    // 本地字体：用户从电脑里挑的文件，存在 IndexedDB，刷新后还能接着用
    this.localfonts = [];
    this.fontFile = document.getElementById('fontFile');
    this.btnFontFile = document.getElementById('btnFontFile');
    this.fontFileState = document.getElementById('fontFileState');
    this.fontLocalRow = document.getElementById('fontLocalRow');
    this.fontLocalName = document.getElementById('fontLocalName');
    this.btnFontDel = document.getElementById('btnFontLocalDel');
  }

  async init() {
    this.textEl.value = readText(KEY_TEXT) || SAMPLE;
    this.bindControls();
    this.bindText();
    await this.loadLibFonts();
    await this.restoreLocalFonts();
    this.refreshControls();
    this.render();

    // 预览里每行的「题 / 中 / 右 / 缩」按钮
    this.pagesEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) this.applyLineAction(+btn.closest('.pl-tools').dataset.line, btn.dataset.act);
    });

    window.addEventListener('afterprint', () => {
      if (this.k !== K_SCREEN) {
        this.k = K_SCREEN;
        this.redraw();
      }
    });

    // 只在预览台「宽度」变化时重算缩放。高度会随 zoom 一起变，也一起响应就会自激。
    let lastW = 0;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      if (Math.abs(w - lastW) < 1) return;
      lastW = w;
      this.rescale();
    });
    ro.observe(this.stage);
    installScrollHints(['.py-side']);
  }

  /* ---------- 配置项 ---------- */

  bindControls() {
    document.querySelectorAll('[data-set]').forEach((el) => {
      const key = el.dataset.set;
      el.addEventListener('input', () => {
        this.cfg[key] = readValue(el);
        this.save();
        this.updateValueLabels();
        this.schedule();
      });
    });

    document.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cfg = { ...this.cfg, ...PRESETS[btn.dataset.preset] };
        this.save();
        this.refreshControls();
        this.schedule();
      });
    });

    // 分段开关：一组按钮共用 data-seg，data-value 是选中后写入的值
    document.querySelectorAll('.py-seg').forEach((seg) => {
      seg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-seg]');
        if (!btn) return;
        this.cfg[btn.dataset.seg] = btn.dataset.value;
        this.save();
        this.refreshControls();
        this.schedule();
      });
    });

    document.getElementById('btnSample').addEventListener('click', () => {
      this.textEl.value = SAMPLE;
      this.saveText();
      this.schedule();
    });
    document.getElementById('btnClearMarks').addEventListener('click', () => {
      this.textEl.value = stripMarks(this.textEl.value);
      this.saveText();
      this.schedule();
    });
    document.getElementById('btnReset').addEventListener('click', () => {
      this.cfg = { ...DEFAULTS };
      this.save();
      this.refreshControls();
      this.schedule();
    });
    document.getElementById('btnPrint').addEventListener('click', () => this.print());
    document.getElementById('btnExport').addEventListener('click', () => this.exportHtml());

    // 本地字体：按钮挑文件、也可以把文件直接拖进页面
    this.btnFontFile.addEventListener('click', () => this.fontFile.click());
    this.fontFile.addEventListener('change', () => {
      const f = this.fontFile.files && this.fontFile.files[0];
      this.fontFile.value = '';
      if (f) this.addLocalFontFile(f);
    });
    this.btnFontDel.addEventListener('click', () => this.dropLocalFont());
    ['dragover', 'drop'].forEach((t) => document.addEventListener(t, (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      if (t === 'dragover') { e.preventDefault(); return; }
      const f = files[0];
      if (/\.(ttf|otf|woff2?)$/i.test(f.name)) {
        e.preventDefault();
        this.addLocalFontFile(f);
      }
    }));
  }

  bindText() {
    // Ctrl / Cmd + B：给选中文字加强调标记
    this.textEl.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        this.wrapSelection('*');
      }
    });
    this.textEl.addEventListener('input', () => {
      this.saveText();
      this.schedule();
    });
  }

  wrapSelection(mark) {
    const el = this.textEl;
    const { selectionStart: s, selectionEnd: e, value } = el;
    if (s === e) return;
    el.value = value.slice(0, s) + mark + value.slice(s, e) + mark + value.slice(e);
    el.setSelectionRange(s + 1, e + 1);
    this.saveText();
    this.schedule();
  }

  refreshControls() {
    document.querySelectorAll('[data-set]').forEach((el) => {
      const v = this.cfg[el.dataset.set];
      if (el.type === 'checkbox') el.checked = !!v;
      else el.value = v;
      // 选项对不上就说明这个字体已经没了（本地字体被清掉之类），退回默认，别留个空白下拉框
      if (el.id === 'fontPick' && el.value !== String(v)) {
        this.cfg.font = DEFAULTS.font;
        el.value = this.cfg.font;
      }
    });
    this.refreshLocalFontRow();
    document.querySelectorAll('[data-seg]').forEach((btn) => {
      btn.classList.toggle('is-active', this.cfg[btn.dataset.seg] === btn.dataset.value);
    });
    this.updateValueLabels();
  }

  /** 「当前使用本地字体 + 移除」这一行只在选中本地字体时出现 */
  refreshLocalFontRow() {
    const cur = String(this.cfg.font || '');
    const isLocal = cur.startsWith('@local_');
    this.fontLocalRow.hidden = !isLocal;
    if (!isLocal) return;
    const hit = this.localfonts.find((f) => f.file === cur.slice(1));
    this.fontLocalName.textContent = hit ? `当前：${hit.name}` : '当前：本地字体';
  }

  updateValueLabels() {
    document.querySelectorAll('[data-val]').forEach((span) => {
      const key = span.dataset.val;
      const unit = span.dataset.unit || '';
      span.textContent = this.cfg[key] + unit;
    });
  }

  save() {
    writeJson(KEY_CFG, this.cfg);
  }

  saveText() {
    writeText(KEY_TEXT, this.textEl.value);
  }

  schedule() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.render(), 120);
  }

  /* ---------- 字体 ---------- */

  async loadLibFonts() {
    try {
      const res = await fetch('./fonts/fonts.json');
      if (!res.ok) return;
      const data = await res.json();
      this.lib = data.fonts || [];
      const og = document.createElement('optgroup');
      og.label = '站内字库（网络字体）';
      this.lib.forEach((f) => og.append(new Option(f.name, '@' + f.file)));
      this.fontSel.append(og);
    } catch (e) {
      /* 字库列表拉不到就不显示，不影响系统字体 */
    }
  }

  /* ---------- 本地字体 ---------- */

  /** 「本地字体」这一组下拉选项，用到时才建，避免空 optgroup 露出个空标题 */
  localGroup() {
    let og = this.fontSel.querySelector('optgroup[data-local]');
    if (!og) {
      og = document.createElement('optgroup');
      og.label = '本地字体（来自电脑文件）';
      og.dataset.local = '1';
      this.fontSel.append(og);
    }
    return og;
  }

  setFontState(text) {
    this.fontFileState.textContent = text;
  }

  /** 把一次本地字体登记进 lib —— 绘制时的 fontFamily / ensureFont 都靠这张表 */
  registerLocalFont({ id, name, blob }) {
    const file = `local_${id}`;
    const url = URL.createObjectURL(blob);
    const old = this.localfonts.find((f) => f.id === id);
    if (old) URL.revokeObjectURL(old.url);
    this.localfonts = this.localfonts.filter((f) => f.id !== id);
    this.localfonts.push({ id, file, url, name });
    this.lib = this.lib.filter((f) => f.file !== file);
    this.lib.push({ file, path: url, name, cat: 'local', local: true });
    return file;
  }

  /** 上次挑过的本地字体，从 IndexedDB 里恢复成可选字体 */
  async restoreLocalFonts() {
    const items = await listLocalFonts();
    if (!items.length) return;
    for (const rec of items) {
      if (this.lib.some((f) => f.file === `local_${rec.id}`)) continue;
      const file = this.registerLocalFont(rec);
      this.localGroup().append(new Option(rec.name, '@' + file));
    }
  }

  /** 读一个本地字体文件：先让浏览器真的解析成功，再入库、入下拉、切过去 */
  async addLocalFontFile(file) {
    if (!file) return;
    const ext = (file.name.match(/\.([A-Za-z0-9]+)$/) || [])[1] || '';
    if (!/^(ttf|otf|woff2?)$/i.test(ext)) {
      this.setFontState(`不支持 .${ext}，请用 ttf / otf / woff`);
      return;
    }
    const name = file.name.replace(/\.[^.]+$/, '') || file.name;
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.setFontState('正在读取字体…');
    const f = this.registerLocalFont({ id, name, blob: file });
    const entry = this.localfonts.find((x) => x.file === f);
    try {
      const face = new FontFace(`GLYPH_${f}`, `url("${entry.url}")`);
      await face.load(); // 浏览器读不了（加密、损坏、ttc 集合）会在这里抛错
      document.fonts.add(face);
      this.fontFaces.add(f);
      this.localGroup().append(new Option(name, '@' + f));
      this.cfg.font = '@' + f;
      // 存进 IndexedDB，刷新后还在；存不进去（隐私模式）也不影响这次使用
      await saveLocalFont({ id, name, blob: file }).catch(() => {});
      this.save();
      this.refreshControls();
      this.schedule();
      this.setFontState(`已载入：${name}`);
    } catch (e) {
      // 加载失败就撤销登记，别在下拉框里留一个用不了的名字
      URL.revokeObjectURL(entry.url);
      this.localfonts = this.localfonts.filter((x) => x.file !== f);
      this.lib = this.lib.filter((x) => x.file !== f);
      this.setFontState('这个文件浏览器读不出来，换个 ttf / otf 试试');
    }
  }

  /** 移除当前正在用的本地字体（连同存下来的文件） */
  async dropLocalFont() {
    const cur = String(this.cfg.font || '');
    if (!cur.startsWith('@local_')) return;
    const file = cur.slice(1);
    const hit = this.localfonts.find((f) => f.file === file);
    if (hit) {
      URL.revokeObjectURL(hit.url);
      await removeLocalFont(hit.id);
    }
    this.localfonts = this.localfonts.filter((f) => f.file !== file);
    this.lib = this.lib.filter((f) => f.file !== file);
    this.fontFaces.delete(file);
    [...this.fontSel.options].forEach((o) => {
      if (o.value === '@' + file) o.remove();
    });
    this.cfg.font = DEFAULTS.font;
    this.save();
    this.refreshControls();
    this.schedule();
    this.setFontState('已移除本地字体，回到系统字体');
  }

  /** 站内字体要用 FontFace 注入后 canvas 才认；系统字体只用 document.fonts.load 预热一下 */
  async ensureFont() {
    const cfg = this.cfg;
    const fam = fontFamily(cfg, this.lib);
    try {
      if (cfg.font.startsWith('@')) {
        const file = cfg.font.slice(1);
        const hit = this.lib.find((f) => f.file === file);
        if (hit && !this.fontFaces.has(file)) {
          const face = new FontFace(`GLYPH_${file}`, `url("${hit.path}")`);
          await face.load();
          document.fonts.add(face);
          this.fontFaces.add(file);
        }
      } else {
        await document.fonts.load(`${cfg.fontSize}px ${fam}`, '永清静经');
      }
    } catch (e) {
      /* 字体加载失败就退回系统字体栈里的下一个 */
    }
    return fam;
  }

  /* ---------- 字典 ---------- */

  async resolve(tokens) {
    const need = new Set();
    tokens.forEach((t) => {
      if (t.t === 'han' && !t.py) {
        const cp = t.ch.codePointAt(0);
        if (!this.pyCache.has(cp)) need.add(cp);
      }
    });
    await Promise.all(
      [...need].map(async (cp) => {
        const r = await this.dict.entry(cp);
        this.pyCache.set(cp, r && r.entry && r.entry.p ? r.entry.p : '');
      }),
    );
    tokens.forEach((t) => {
      if (t.t === 'han' && !t.py) t.py = this.pyCache.get(t.ch.codePointAt(0)) || '';
    });
  }

  /* ---------- 渲染 ---------- */

  async render() {
    const seq = ++this._seq;
    const lines = this.textEl.value.split('\n').map(parseLine);
    await this.resolve(lines.flatMap((l) => l.tokens));
    if (seq !== this._seq) return;

    const family = await this.ensureFont();
    if (seq !== this._seq) return;
    this._family = family;

    const layout = paginate(lines, this.cfg, (ch, st) => this.measureWord(ch, st));
    this._layout = layout;
    this._missing = this.collectMissing(layout);

    this.buildPages(layout);
    this.rescale();

    const n = lines.filter((l) => !l.blank).length;
    this.statsEl.innerHTML = `<b>${layout.pages.length}</b> 页 · <b>${n}</b> 行 · 每页 ${this.linesHint()}`;
    const chars = [...this._missing];
    if (chars.length && this.cfg.showPinyin) {
      this.missEl.hidden = false;
      this.missEl.textContent = '字典未收录读音：' + chars.join(' ') + '（可在字后写 {yin} 手动指定，格底会标琥珀色短线）';
    } else {
      this.missEl.hidden = true;
    }
  }

  measureWord(ch, st) {
    this.mctx.font = `${st.weight} ${st.fs}px ${this._family}`;
    return this.mctx.measureText(ch).width;
  }

  collectMissing(layout) {
    const set = new Set();
    if (!this.cfg.showPinyin) return set;
    layout.pages.forEach((p) => p.lines.forEach((L) => L.rows.forEach((r) => r.tokens.forEach(({ tok }) => tok.t === 'han' && !tok.py && set.add(tok.ch)))));
    return set;
  }

  /** 每页一个 canvas，行级悬浮按钮按排版坐标叠在上面 */
  buildPages(layout) {
    const [W, H] = layout.pageMm;
    const pageW = W * MM;
    const frag = document.createDocumentFragment();
    this.canvases = [];

    layout.pages.forEach((page) => {
      const div = document.createElement('div');
      div.className = 'py-page';
      const canvas = document.createElement('canvas');
      div.append(canvas);
      drawPage(canvas, page, layout, this.cfg, this.k, this._family);

      page.lines.forEach((L) => {
        if (L.blank) return;
        const a = lineAnchor(L, layout, this.cfg);
        const tools = document.createElement('div');
        tools.className = 'pl-tools';
        tools.dataset.line = L.idx;
        const left = Math.min(a.left + 6, pageW - this.cfg.marginSide * MM - 100);
        tools.style.left = Math.max(0, left) + 'px';
        tools.style.top = Math.max(0, a.top - 11) + 'px';
        const on = (v) => (v ? ' class="on"' : '');
        tools.innerHTML =
          `<button type="button" data-act="title"${on(L.ln.title)} title="标题行：居中放大">题</button>` +
          `<button type="button" data-act="center"${on(!L.ln.title && L.ln.align === 'center')} title="居中">中</button>` +
          `<button type="button" data-act="right"${on(L.ln.align === 'right')} title="右对齐">右</button>` +
          `<button type="button" data-act="indent"${on(L.ln.indent)} title="首行缩进两字">缩</button>`;
        div.append(tools);
      });

      frag.append(div);
      this.canvases.push(canvas);
    });

    this.pagesEl.replaceChildren(frag);
    this.printCss.textContent = `@page{size:${W}mm ${H}mm;margin:0}`;
  }

  linesHint() {
    return this.cfg.linesPerPage > 0 ? `${this.cfg.linesPerPage} 行（手动）` : '自动';
  }

  /**
   * 预览缩放比例。
   * 必须量 .py-stage（没有被 zoom 影响），不能量 pagesEl 自己：
   * zoom 会改变它自身的布局宽度，读自己的 clientWidth 等于把上一次的缩放结果当输入，
   * 每帧越算越小，页面持续重排重采样，看上去就是抖动加重影。
   */
  computeScale() {
    if (!this._layout) return 1;
    const [w] = this._layout.pageMm;
    const pad = 16 * 2; // .py-stage 左右内边距
    const avail = this.stage.clientWidth - pad - 8;
    const s = Math.min(1, Math.max(0.3, avail / (w * MM)));
    return Math.round(s * 1000) / 1000; // 去掉无意义的尾数，避免反复触发重绘
  }

  rescale() {
    const s = this.computeScale();
    // 变化小于 0.2% 不动手：既省重采样，也断开残余的抖动回路
    if (this._scale != null && Math.abs(s - this._scale) < 0.002) return;
    this._scale = s;
    this.pagesEl.style.zoom = s;
  }

  /** 用当前的 k 重画全部页面（打印前换到 300 dpi、打印后换回预览精度） */
  redraw() {
    if (!this._layout) return;
    this._layout.pages.forEach((page, i) => drawPage(this.canvases[i], page, this._layout, this.cfg, this.k, this._family));
  }

  /* ---------- 行级操作（来自预览里的悬浮按钮） ---------- */

  applyLineAction(id, act) {
    const lines = this.textEl.value.split('\n');
    if (lines[id] == null) return;
    const ln = parseLine(lines[id]);
    if (ln.blank && act !== 'indent') return;

    if (act === 'title') {
      ln.title = !ln.title;
      if (ln.title) ln.align = 'center';
    } else if (act === 'center') {
      ln.align = ln.align === 'center' || ln.title ? 'left' : 'center';
      ln.title = false;
    } else if (act === 'right') {
      ln.align = ln.align === 'right' ? 'left' : 'right';
      ln.title = false;
    } else if (act === 'indent') {
      ln.indent = ln.indent ? 0 : 2;
    }

    lines[id] = serializeLine(ln);
    this.textEl.value = lines.join('\n');
    this.saveText();
    this.render();
  }

  /* ---------- 输出 ---------- */

  async print() {
    if (!this._layout) return;
    this.k = this.printK();
    this.redraw();
    // 等这一版位图真正上屏再触发打印，否则部分浏览器会拿到重绘前的帧
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.print();
  }

  /** 出图倍率：每排版像素（96dpi）对应几个位图像素 */
  printK() {
    const dpi = Number(this.cfg.printDpi) || PRINT_DPI;
    return Math.min(8, Math.max(1, dpi / 96));
  }

  async exportHtml() {
    if (!this._layout) return;
    const [W, H] = this._layout.pageMm;
    // 先按出图精度重画一遍，导出的 PNG 才不是屏幕预览那张 2 倍图
    const back = this.k;
    this.k = this.printK();
    this.redraw();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const imgs = this.canvases.map((c) => c.toDataURL('image/png'));
    this.k = back;
    this.redraw();
    const pages = imgs
      .map((src) => `<div class="pg"><img src="${src}" alt=""></div>`)
      .join('');
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>拼音排版</title><style>
html,body{margin:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.pg{width:${W}mm;height:${H}mm;page-break-after:always;break-after:page;overflow:hidden}
.pg:last-child{page-break-after:auto;break-after:auto}
.pg img{display:block;width:${W}mm;height:${H}mm}
@page{size:${W}mm ${H}mm;margin:0}
</style></head><body>${pages}</body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `拼音排版-${imgs.length}页.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
}

function readValue(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.dataset.num != null) return Number(el.value);
  if (el.type === 'number' || el.type === 'range') return Number(el.value);
  return el.value;
}

/** URL 上的查询参数如果和某个配置项同名，就临时覆盖它（不写入本机存储），方便分享版式，如 ?font=@xxx.woff&box=mi */
function fromUrl() {
  const out = {};
  const q = new URLSearchParams(location.search);
  Object.entries(DEFAULTS).forEach(([key, def]) => {
    if (!q.has(key)) return;
    const raw = q.get(key);
    if (typeof def === 'boolean') out[key] = raw === '1' || raw === 'true';
    else if (typeof def === 'number') {
      const n = Number(raw);
      if (!Number.isNaN(n)) out[key] = n;
    } else out[key] = raw;
  });
  return out;
}

window.pinyinMaker = new PinyinMaker();
window.pinyinMaker.init();
