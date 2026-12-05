/**
 * 拼音排版的纯逻辑：行解析、分词、按行分折与分页、Canvas 绘制。
 * 不碰 DOM、不查字典——字典在 main.js 查完回填到 token.py，这里只负责算位置和画。
 *
 * 行首标记（解析后去掉，不参与排版）：
 *   "# "   标题行：居中、放大
 *   ">> "  整行居中
 *   "<< "  整行右对齐
 *   行首 "　　"（两个全角空格）或两个半角空格：首行缩进两字
 * 行内标记：
 *   *文字*   强调色（默认红）
 *   字{pin}  手动指定读音，如 长{zhǎng}、行{xíng}
 */

export const MM = 96 / 25.4;

export const PAPERS = {
  A4: [210, 297],
  A5: [148, 210],
  B5: [176, 250],
  Letter: [215.9, 279.4],
};

export const DEFAULTS = {
  // 页面
  paper: 'A4',
  orientation: 'portrait',
  marginTop: 18,
  marginBottom: 18,
  marginSide: 18,
  linesPerPage: 0, // 0 = 按纸张自动
  pageNum: true,
  bg: '#fbf7ec',
  // 打印 / 导出用的出图精度（dpi）。预览固定 2 倍位图，只有出图前才按这个值重绘
  printDpi: 300,
  // 字与拼音
  font: 'KaiTi, "楷体", "STKaiti", "AR PL UKai CN", "Noto Serif SC", serif',
  pinyinFont: 'sans',
  fontSize: 22,
  pinyinSize: 10.5,
  ink: '#1f232b',
  pinyinColor: '#4b5563',
  emColor: '#c62828',
  pinyinPos: 'top',
  showPinyin: true,
  // 字格
  box: 'tian', // none | box | tian | mi
  boxColor: '#b7b0a0',
  cellGap: 6,
  lineGap: 14,
  titleScale: 1.25,
  // 字格铺排：content 只画有字处 | line 整行铺满到版心右界 | para 铺满但段落末行留白
  gridFill: 'content',
  // 首行缩进的两格是否也画出空格
  gridIndent: false,
  // 标点避头尾：开了右侧会缺格，关掉则每行排满（标点可能落在行首或行尾）
  kinsoku: false,
  // 字面：汉字按墨迹包围盒缩放进格，这是让印章体 / 书法体也能对齐格子的关键
  fit: 'tight', // tight | normal | none
};

export const PRESETS = {
  classic: {
    bg: '#fbf7ec',
    box: 'tian',
    boxColor: '#c9c0a8',
    ink: '#1f232b',
    pinyinColor: '#4b5563',
    emColor: '#c62828',
    font: 'KaiTi, "楷体", "STKaiti", "AR PL UKai CN", "Noto Serif SC", serif',
    pinyinFont: 'sans',
    fontSize: 22,
    pinyinSize: 10.5,
    cellGap: 6,
    lineGap: 14,
    showPinyin: true,
    pinyinPos: 'top',
    paper: 'A4',
  },
  clean: {
    bg: '#ffffff',
    box: 'none',
    boxColor: '#b7b0a0',
    ink: '#1f232b',
    pinyinColor: '#374151',
    emColor: '#c62828',
    font: 'FangSong, "仿宋", "STFangsong", "Noto Serif SC", serif',
    pinyinFont: 'sans',
    fontSize: 20,
    pinyinSize: 10,
    cellGap: 5,
    lineGap: 13,
    showPinyin: true,
    pinyinPos: 'top',
    paper: 'A4',
  },
  plain: {
    bg: '#ffffff',
    box: 'mi',
    boxColor: '#9aa3b2',
    ink: '#1f232b',
    pinyinColor: '#4b5563',
    emColor: '#c62828',
    font: 'KaiTi, "楷体", "STKaiti", "AR PL UKai CN", "Noto Serif SC", serif',
    pinyinFont: 'sans',
    fontSize: 24,
    pinyinSize: 10.5,
    cellGap: 6,
    lineGap: 16,
    gridFill: 'line',
    gridIndent: true,
    showPinyin: false,
    pinyinPos: 'top',
    paper: 'A4',
  },
};

const HAN = /\p{Script=Han}/u;
const WORD = /[A-Za-z0-9'’\-]/;
const SPACE = /\s/;

/** 半角标点 → 全角字形，让它在格子里落到左下（而不是格子正中） */
const PUNCT_FULL = {
  ',': '，', '.': '。', ':': '：', ';': '；', '!': '！', '?': '？',
  '(': '（', ')': '）', '[': '【', ']': '】',
};

/** 解析一行：拆出行首标记和正文 token。 */
export function parseLine(raw) {
  let body = String(raw ?? '');
  let title = false;
  let align = 'left';
  let indent = 0;

  if (/^#\s?/.test(body)) {
    title = true;
    align = 'center';
    body = body.replace(/^#\s?/, '');
  } else if (/^>>\s?/.test(body)) {
    align = 'center';
    body = body.replace(/^>>\s?/, '');
  } else if (/^<<\s?/.test(body)) {
    align = 'right';
    body = body.replace(/^<<\s?/, '');
  }

  if (/^(\u3000\u3000| {2})/.test(body)) {
    indent = 2;
    body = body.replace(/^(\u3000\u3000| {2})/, '');
  }

  body = body.trim();
  return { raw: String(raw ?? ''), body, title, align, indent, blank: body === '', tokens: body ? tokenize(body) : [] };
}

/** 把一行正文切成 token：han（单字）/ punct（标点）/ word（英文数字串）/ space */
export function tokenize(body) {
  const chars = [...body];
  const out = [];
  let em = false;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];

    if (ch === '*') {
      em = !em;
      continue;
    }

    // 手动读音：紧跟在汉字后面的 {yin}
    if (ch === '{') {
      let j = i + 1;
      let s = '';
      while (j < chars.length && chars[j] !== '}') s += chars[j++];
      const last = out[out.length - 1];
      if (last && last.t === 'han' && s.trim()) last.py = s.trim();
      i = j;
      continue;
    }

    if (SPACE.test(ch)) {
      out.push({ t: 'space', ch: ' ', em });
      continue;
    }

    if (HAN.test(ch)) {
      out.push({ t: 'han', ch, py: null, em });
      continue;
    }

    if (WORD.test(ch)) {
      let j = i;
      let s = '';
      while (j < chars.length && WORD.test(chars[j])) s += chars[j++];
      out.push({ t: 'word', ch: s, em });
      i = j - 1;
      continue;
    }

    out.push({ t: 'punct', ch, em });
  }

  return out;
}

/** 把行标记写回文本 */
export function serializeLine({ body, title, align, indent }) {
  const marker = title ? '# ' : align === 'center' ? '>> ' : align === 'right' ? '<< ' : '';
  return marker + (indent ? '　　' : '') + body;
}

/** 去掉所有行的行首标记（保留手动读音和强调） */
export function stripMarks(text) {
  return String(text ?? '')
    .split('\n')
    .map((l) => parseLine(l).body)
    .join('\n');
}

/* ---------------- 版式计算 ---------------- */

export function paperMm(cfg) {
  const [pw, ph] = PAPERS[cfg.paper] || PAPERS.A4;
  return cfg.orientation === 'landscape' ? [ph, pw] : [pw, ph];
}

export function fontFamily(cfg, lib = []) {
  if (!cfg.font.startsWith('@')) return cfg.font;
  const file = cfg.font.slice(1);
  return lib.some((f) => f.file === file) ? `"GLYPH_${file}", ${DEFAULTS.font}` : DEFAULTS.font;
}

export function pinyinFamily(cfg) {
  return cfg.pinyinFont === 'serif'
    ? 'Georgia, "Times New Roman", "Noto Serif SC", serif'
    : '"Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
}

/** 一行的字号、字距、拼音行高：标题行放大且字距更宽 */
export function lineStyle(ln, cfg) {
  const showPy = !!cfg.showPinyin;
  const base = Number(cfg.fontSize) || 20;
  const pfs = showPy ? Number(cfg.pinyinSize) || 10 : 0;
  const fs = ln.title ? base * (Number(cfg.titleScale) || 1) : base;
  const gap = ln.title ? fs * 0.45 : Number(cfg.cellGap) || 0;
  return { fs, gap, pfs, pyRow: showPy ? pfs * 1.3 : 0, weight: ln.title ? 600 : 400 };
}

function tokWidth(t, st, measure) {
  // 汉字、标点、空格一律占一个整格：田字格读本里标点也写在自己的格子里，
  // 标点的字面（墨迹）由字体自身的全角字面决定，落在格子的左下角。
  if (t.t === 'han' || t.t === 'punct' || t.t === 'space') return st.fs;
  return measure(t.ch, st);
}

const NO_START = /[，。、；：？！）］｝」』】》〉”’…—～·,.;:!?)\]}%]/; // 不能出现在行首
const NO_END = /[（［｛「『【《〈“‘(\[{]/; // 不能出现在行尾

/**
 * 把一行 token 按可用宽度折成若干行，记下每个 token 的横向位置。
 *
 * 位置一律按「列」算：一个格占一列，列宽 = 字宽 + 字距。
 * 这样每一行的第 k 个格子都落在 k × 列宽 上，跨行、跨段、跨页都是同一套竖线，
 * 不会因为某个字宽度的小数、或者行首对齐方式的差异而错位。
 * 英文数字串按自身宽度向上取整成若干列。
 */
function wrapRow(tokens, st, avail, measure, firstAvail, kinsoku) {
  const pitch = st.fs + st.gap;
  const maxCols = Math.max(1, Math.floor((avail + st.gap) / pitch + 1e-6));
  // 首行有缩进时可用宽度更小，续行回到满宽，否则缩进段的续行会白少排两格
  const maxColsFirst = firstAvail != null
    ? Math.max(1, Math.floor((firstAvail + st.gap) / pitch + 1e-6))
    : maxCols;
  const items = tokens.map((tok) => {
    const w = tokWidth(tok, st, measure);
    const cols = tok.t === 'word' ? Math.max(1, Math.ceil(w / pitch - 1e-6)) : 1;
    return { tok, w, cols };
  });

  const rows = [];
  let row = [];
  let col = 0;
  for (const it of items) {
    const limit = rows.length === 0 ? maxColsFirst : maxCols;
    if (row.length && col + it.cols > limit) {
      rows.push(row);
      row = [];
      col = 0;
    }
    row.push(it);
    col += it.cols;
  }
  if (row.length) rows.push(row);

  // 避头尾（可选）：收尾标点不落行首（把上一行末尾的字一起带下来），
  // 起始括号不落行尾（把它一起推到下一行）。代价是被搬走的那一行右侧会缺一两格，
  // 所以默认关闭——田字格里行尾齐平比标点位置更要紧。
  if (kinsoku) {
    for (let i = 1; i < rows.length; i++) {
      for (let guard = 0; guard < 64; guard++) {
        const cur = rows[i];
        const prev = rows[i - 1];
        if (!cur.length || prev.length < 2) break;
        const head = cur[0].tok;
        const tail = prev[prev.length - 1].tok;
        const badHead = head.t === 'punct' && NO_START.test(head.ch);
        const badTail = tail.t === 'punct' && NO_END.test(tail.ch);
        if (!badHead && !badTail) break;
        cur.unshift(prev.pop());
      }
    }
  }

  return rows.length
    ? rows.map((r) => {
        let c = 0;
        const out = r.map((it) => {
          const o = { tok: it.tok, x: c * pitch, w: it.w, cols: it.cols };
          c += it.cols;
          return o;
        });
        return { tokens: out, width: c * pitch - st.gap };
      })
    : [{ tokens: [], width: 0 }];
}

/**
 * 分页：按每行实际折出的行数累加高度，放不下就换页。
 * measure(ch, style) 给出英文 / 数字串的像素宽度；不传则按 0.55em 估。
 */
export function paginate(lines, cfg, measure) {
  const m = measure || ((ch, st) => [...ch].length * st.fs * 0.55);
  const [W, H] = paperMm(cfg);
  const contentW = (W - 2 * cfg.marginSide) * MM;
  const pageRoom = cfg.pageNum ? 10 * MM : 0;
  const contentH = ((H - cfg.marginTop - cfg.marginBottom) * MM - pageRoom) * 0.985;
  const limit = cfg.linesPerPage > 0 ? cfg.linesPerPage : Infinity;

  const pages = [];
  let cur = [];
  let y = 0;

  const pushPage = () => {
    while (cur.length && cur[cur.length - 1].ln.blank) cur.pop();
    if (cur.length) pages.push(cur);
    cur = [];
    y = 0;
  };

  lines.forEach((ln, idx) => {
    if (ln.blank) {
      if (!cur.length) return; // 页首不留空行
      const h = (Number(cfg.fontSize) || 20) * 0.5;
      if (y + h > contentH) pushPage();
      cur.push({ ln, idx, top: y, h, blank: true, rows: [] });
      y += h;
      return;
    }

    const st = lineStyle(ln, cfg);
    const indentPx = ln.indent ? (st.fs + st.gap) * 2 : 0; // 缩进两格（含两格之间的字距），正好落在列栅格上
    const rows = wrapRow(ln.tokens, st, contentW, m, contentW - indentPx, !!cfg.kinsoku);
    const h = rows.length * (st.pyRow + st.fs + (Number(cfg.lineGap) || 0));

    if (cur.length && (y + h > contentH || cur.length >= limit)) pushPage();
    cur.push({ ln, idx, top: y, h, blank: false, rows, indentPx, ...st });
    y += h;
  });
  pushPage();

  if (!pages.length) pages.push([]);
  return {
    pages: pages.map((ls, index) => ({ lines: ls, index, total: pages.length })),
    contentW,
    contentH,
    pageMm: [W, H],
  };
}

/* ---------------- Canvas 绘制 ---------------- */

const metricCache = new Map();

/**
 * 量一个字的墨迹包围盒。
 * 注意 actualBoundingBox* 是相对「当前 textBaseline 对齐点」量的，不是相对字母基线，
 * 所以量之前必须把对齐方式固定成 alphabetic，否则拼音画完留下的 middle 会让整个框对称错位。
 */
function inkBox(ctx, ch, font) {
  const key = font + '|' + ch;
  let m = metricCache.get(key);
  if (!m) {
    ctx.save();
    ctx.font = font;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const t = ctx.measureText(ch);
    const left = t.actualBoundingBoxLeft || 0;
    const right = t.actualBoundingBoxRight || 0;
    const asc = t.actualBoundingBoxAscent || 0;
    const desc = t.actualBoundingBoxDescent || 0;
    m = { ok: left + right + asc + desc > 0, left, right, asc, desc };
    ctx.restore();
    if (metricCache.size > 5000) metricCache.clear();
    metricCache.set(key, m);
  }
  return m;
}

function drawGrid(ctx, x, y, w, h, cfg, full) {
  ctx.strokeStyle = cfg.boxColor;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  if (!full || (cfg.box !== 'tian' && cfg.box !== 'mi')) return;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x + w / 2, y);
  ctx.lineTo(x + w / 2, y + h);
  ctx.moveTo(x, y + h / 2);
  ctx.lineTo(x + w, y + h / 2);
  if (cfg.box === 'mi') {
    ctx.moveTo(x + 1, y + 1);
    ctx.lineTo(x + w - 1, y + h - 1);
    ctx.moveTo(x + w - 1, y + 1);
    ctx.lineTo(x + 1, y + h - 1);
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * 画一个汉字到格子正中。按墨迹包围盒缩放：
 *   tight   以墨迹为准，四周留 10% 空白，最大放大 1.2 倍（印章体 / 书法体的字面普遍偏小）
 *   normal  只居中不缩放，保留字体原本的大小关系
 *   none    完全按字体自身的基线和 advance 排，不做任何修正
 */
function drawHan(ctx, ch, cx, cy, size, font, mode) {
  ctx.save();
  ctx.font = font;
  if (mode === 'none') {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch, cx, cy);
    ctx.restore();
    return;
  }
  const m = inkBox(ctx, ch, font);
  if (!m.ok) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch, cx, cy);
    ctx.restore();
    return;
  }
  let s = 1;
  if (mode === 'tight') {
    const inner = size * 0.8;
    s = Math.min(inner / (m.left + m.right), inner / (m.asc + m.desc), 1.2);
  }
  // 墨迹中心相对基线原点的偏移，画的时候反向补偿掉
  const ox = (m.right - m.left) / 2;
  const oy = (m.asc - m.desc) / 2;
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(ch, -ox, oy);
  ctx.restore();
}

/**
 * 一行的起排位置。缩进两格是 2 个列宽，居中和右对齐会把结果吸附到最近的列线上，
 * 所以任何一行、任何一个格子都落在同一套竖线上。
 */
function rowStart(L, row, ri, contentW) {
  const pitch = L.fs + L.gap;
  const cols = Math.max(1, Math.round((row.width + L.gap) / pitch));
  // 标题的字格比正文大，本来就不可能和正文同一套竖线，保持它的光学居中
  if (L.ln.title) return Math.max(0, (contentW - row.width) / 2);
  if (L.ln.align === 'left') return Math.max(0, ri === 0 ? L.indentPx : 0);
  // 居中和右对齐都按「整版能放几列」来算，保证右侧和铺满的格子收在同一条线上
  const maxCols = Math.max(cols, Math.floor((contentW + L.gap) / pitch + 1e-6));
  if (L.ln.align === 'center') return Math.max(0, Math.round((maxCols - cols) / 2) * pitch);
  return Math.max(0, (maxCols - cols) * pitch);
}

/**
 * 把一页画到 canvas 上。k = 每个排版像素（96dpi）用几个位图像素；
 * 屏幕预览 2 即可，打印用 300/96 ≈ 3.125。canvas 的 CSS 尺寸同步设成页面的 mm 尺寸。
 */
export function drawPage(canvas, page, layout, cfg, k, font) {
  const [W, H] = layout.pageMm;
  const w = W * MM;
  const h = H * MM;
  canvas.width = Math.ceil(w * k);
  canvas.height = Math.ceil(h * k);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';

  const ctx = canvas.getContext('2d');
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.fillStyle = cfg.bg;
  ctx.fillRect(0, 0, w, h);

  const my = cfg.marginTop * MM;
  ctx.translate(cfg.marginSide * MM, my);

  const pyFam = pinyinFamily(cfg);
  const pyBelow = cfg.pinyinPos === 'bottom';
  const fit = cfg.fit || 'tight';
  const boxOn = cfg.box !== 'none';

  for (const L of page.lines) {
    if (L.blank) continue;
    const rowH = L.pyRow + L.fs + (Number(cfg.lineGap) || 0);
    L.rows.forEach((row, ri) => {
      const top = L.top + ri * rowH;
      const charTop = top + (pyBelow ? 0 : L.pyRow);
      const pyMid = L.pyRow ? top + (pyBelow ? L.fs + L.pyRow / 2 : L.pyRow / 2) : 0;
      let start = rowStart(L, row, ri, layout.contentW);

      // 补格：把有字处以外的空位也画成空格，撑满整行；段落末行可留白
      if (boxOn && cfg.gridFill && cfg.gridFill !== 'content') {
        const lastRow = ri === L.rows.length - 1;
        if (!(cfg.gridFill === 'para' && lastRow)) {
          const pitch = L.fs + L.gap;
          // 先跳过有字的那一段，再一路铺到版心右界
          let fx = start;
          while (fx + L.fs <= start + row.width + 0.5) fx += pitch;
          for (; fx + L.fs <= layout.contentW + 0.5; fx += pitch) {
            drawGrid(ctx, fx, charTop, L.fs, L.fs, cfg, true);
          }
          // 居中 / 右对齐的行，左边也补齐
          if (L.ln.align !== 'left') {
            for (let lx = start - pitch; lx > -0.5; lx -= pitch) {
              drawGrid(ctx, lx, charTop, L.fs, L.fs, cfg, true);
            }
          }
        }
      }

      // 首行缩进的两格也画出来（「只画缩进格」= 关掉铺满、只开这一项）
      if (boxOn && cfg.gridIndent && ri === 0 && L.ln.align === 'left' && L.indentPx > 0) {
        const pitch = L.fs + L.gap;
        for (let ix = 0; ix + L.fs <= start + 0.5; ix += pitch) {
          drawGrid(ctx, ix, charTop, L.fs, L.fs, cfg, true);
        }
      }

      for (const { tok, x, w } of row.tokens) {
        const cx = start + x;
        const color = tok.em ? cfg.emColor : cfg.ink;

        // 汉字、标点、空格都画完整田字格（含十字虚线），空格格内留白
        if (boxOn && tok.t !== 'word') drawGrid(ctx, cx, charTop, w, L.fs, cfg, true);

        if (tok.t === 'word') {
          ctx.fillStyle = color;
          ctx.font = `${L.weight} ${L.fs}px ${font}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(tok.ch, cx + w / 2, charTop + L.fs / 2 + L.fs * 0.04);
          continue;
        }

        if (tok.t === 'space') continue; // 只占格，不落墨

        if (tok.t === 'punct') {
          // 按字体自身的全角字面排：不缩字号、不挪位置，
          // 「，。」自然落在格子左下，「“」落在上方，这才是标准的标点占格。
          // 半角标点换成对应的全角字形，否则会浮在格子正中央。
          const glyph = PUNCT_FULL[tok.ch] || tok.ch;
          ctx.fillStyle = color;
          ctx.font = `${L.weight} ${L.fs}px ${font}`;
          ctx.textAlign = 'center';
          // 按字母基线落笔：全角标点的墨迹贴在基线附近（，。在左下、：在左下、括号在左侧），
          // 基线压到格底上方 12% 处，标点就不会越出下框线
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(glyph, cx + w / 2, charTop + L.fs * 0.88);
          continue;
        }

        if (L.pyRow) {
          if (tok.py) {
            let size = L.pfs;
            ctx.font = `${size}px ${pyFam}`;
            const tw = ctx.measureText(tok.py).width;
            const avail = L.fs + L.gap * 0.9;
            if (tw > avail) {
              size *= avail / tw;
              ctx.font = `${size}px ${pyFam}`;
            }
            ctx.fillStyle = cfg.pinyinColor;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(tok.py, cx + w / 2, pyMid);
          } else {
            // 字典没收录：格底一道琥珀色短线提示
            ctx.fillStyle = '#f59e0b';
            ctx.fillRect(cx + w * 0.3, charTop + L.fs - 2, w * 0.4, 1.5);
          }
        }

        ctx.fillStyle = color;
        drawHan(ctx, tok.ch, cx + w / 2, charTop + L.fs / 2, L.fs, `${L.weight} ${L.fs}px ${font}`, fit);
      }
    });
  }

  if (cfg.pageNum && page.total > 1) {
    ctx.fillStyle = '#9aa3b2';
    ctx.font = `10px ${pyFam}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const fromBottom = Math.max(2, cfg.marginBottom / 2 - 2) * MM;
    ctx.fillText(`${page.index + 1} / ${page.total}`, layout.contentW / 2, h - my - fromBottom + 3);
  }
  return canvas;
}

/** 一行在页面上的位置（CSS px，相对页面左上角），给行级悬浮按钮定位用 */
export function lineAnchor(L, layout, cfg) {
  const row = L.rows[0];
  const start = rowStart(L, row, 0, layout.contentW);
  return {
    left: cfg.marginSide * MM + start + row.width,
    top: cfg.marginTop * MM + L.top + (cfg.pinyinPos === 'bottom' ? 0 : L.pyRow) + L.fs / 2,
  };
}
