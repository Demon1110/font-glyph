/**
 * 数织识别页 core 单测。
 * 跑法：node tests/nonogram-scan.test.mjs
 */
import {
  BLACK,
  WHITE,
  UNKNOWN,
  parseClue,
  formatClue,
  spanLength,
  cluesFromBits,
  cluesFromGrid,
  lineSolve,
  enumerateLineMasks,
  solvePuzzle,
  diagnose,
  suggestClue,
  fitEquidistant,
  otsu,
  binarize,
  darkBinarize,
  lineSpans,
  analyzeImage
} from '../games/nonogram-scan/nonogram-scan-core.js';

let pass = 0;
const fail = [];

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    return;
  }
  fail.push(`${name}${extra === undefined ? '' : ` → ${JSON.stringify(extra)}`}`);
}

function eq(name, a, b) {
  ok(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });
}

/* ---------------- 线索文本 ---------------- */

eq('parseClue 空格分隔', parseClue('2 5'), [2, 5]);
eq('parseClue 逗号分隔', parseClue('1, 1, 2'), [1, 1, 2]);
eq('parseClue 全角顿号', parseClue('3、2'), [3, 2]);
eq('parseClue 单个 0 视为空', parseClue('0'), []);
eq('parseClue 空串', parseClue(''), []);
ok('parseClue 拒绝过大数字', parseClue('120') === null);
eq('formatClue 空线索', formatClue([]), '0');
eq('formatClue 常规', formatClue([3, 1, 1]), '3 1 1');
eq('spanLength', spanLength([3, 1, 1]), 7);
eq('spanLength 空', spanLength([]), 0);

/* ---------------- 线索反推 ---------------- */

eq('cluesFromBits', cluesFromBits([1, 1, 0, 1, 0, 0, 1]), [2, 1, 1]);
eq('cluesFromBits 全白', cluesFromBits([0, 0, 0]), []);
eq('cluesFromBits 全黑', cluesFromBits([1, 1, 1]), [3]);

/* ---------------- 单线求解 vs 暴力枚举 ---------------- */

function bruteLine(n, clue, known) {
  // 枚举 2^n 种排布，收集所有合法解，求逐格共识
  let any = false;
  const canBlack = new Array(n).fill(false);
  const canWhite = new Array(n).fill(false);
  const total = 1 << n;
  for (let m = 0; m < total; m++) {
    const bits = [];
    for (let i = 0; i < n; i++) bits.push((m >> i) & 1);
    let clash = false;
    for (let i = 0; i < n; i++) {
      if (known[i] === BLACK && bits[i] !== 1) clash = true;
      if (known[i] === WHITE && bits[i] !== 0) clash = true;
    }
    if (clash) continue;
    if (JSON.stringify(cluesFromBits(bits)) !== JSON.stringify(clue)) continue;
    any = true;
    for (let i = 0; i < n; i++) {
      if (bits[i]) canBlack[i] = true;
      else canWhite[i] = true;
    }
  }
  if (!any) return null;
  const out = [];
  for (let i = 0; i < n; i++) {
    if (canBlack[i] && canWhite[i]) out.push(UNKNOWN);
    else if (canBlack[i]) out.push(BLACK);
    else out.push(WHITE);
  }
  return out;
}

let lineMismatch = 0;
let lineCases = 0;
let seed = 20261231;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

for (let trial = 0; trial < 400; trial++) {
  const n = 3 + Math.floor(rnd() * 7); // 3..9
  const pattern = [];
  for (let i = 0; i < n; i++) pattern.push(rnd() < 0.45 ? 1 : 0);
  const clue = cluesFromBits(pattern);
  // 随机遮住一部分格子当已知条件
  const known = new Array(n).fill(UNKNOWN);
  for (let i = 0; i < n; i++) {
    const r = rnd();
    if (r < 0.35) known[i] = pattern[i] ? BLACK : WHITE;
    else if (r < 0.45) known[i] = pattern[i] ? WHITE : BLACK; // 故意制造矛盾
  }
  const got = lineSolve(n, clue, known);
  const want = bruteLine(n, clue, known);
  lineCases++;
  const g = got ? Array.from(got) : null;
  if (JSON.stringify(g) !== JSON.stringify(want)) {
    lineMismatch++;
    if (lineMismatch <= 3) fail.push(`lineSolve 与暴力不一致 n=${n} clue=${JSON.stringify(clue)} known=${JSON.stringify(known)} got=${JSON.stringify(g)} want=${JSON.stringify(want)}`);
  }
}
ok(`lineSolve 与暴力枚举对拍 ${lineCases} 组`, lineMismatch === 0, { lineMismatch });

/* ---------------- 排布枚举 vs 暴力枚举 ---------------- */

function bruteMasks(n, clue, known) {
  const out = [];
  for (let m = 0; m < 1 << n; m++) {
    const bits = [];
    let clash = false;
    for (let i = 0; i < n; i++) {
      const b = (m >> i) & 1;
      bits.push(b);
      if (known[i] === BLACK && b !== 1) clash = true;
      if (known[i] === WHITE && b !== 0) clash = true;
    }
    if (clash) continue;
    if (JSON.stringify(cluesFromBits(bits)) !== JSON.stringify(clue)) continue;
    out.push(bits.join(''));
  }
  return out.sort();
}

let maskMismatch = 0;
let maskCases = 0;
for (let trial = 0; trial < 400; trial++) {
  const n = 3 + Math.floor(rnd() * 7);
  const pattern = [];
  for (let i = 0; i < n; i++) pattern.push(rnd() < 0.45 ? 1 : 0);
  const clue = cluesFromBits(pattern);
  const known = new Array(n).fill(UNKNOWN);
  for (let i = 0; i < n; i++) {
    const r = rnd();
    if (r < 0.35) known[i] = pattern[i] ? BLACK : WHITE;
    else if (r < 0.45) known[i] = pattern[i] ? WHITE : BLACK;
  }
  const got = enumerateLineMasks(n, clue, known).map((m) => m.join('')).sort();
  const want = bruteMasks(n, clue, known);
  maskCases++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    maskMismatch++;
    if (maskMismatch <= 3) fail.push(`enumerateLineMasks 不一致 n=${n} clue=${JSON.stringify(clue)} known=${JSON.stringify(known)} got=${got} want=${want}`);
  }
}
ok(`enumerateLineMasks 与暴力枚举对拍 ${maskCases} 组`, maskMismatch === 0, { maskMismatch });

/* ---------------- 真实题目：唯一解 ---------------- */

const ROWS = [
  [2, 5], [3, 4], [1, 1, 2, 2], [3, 3, 1], [7, 2],
  [7, 2], [4, 3], [3, 1, 1], [3, 4], [3, 3],
  [8], [1, 6], [1, 6], [2, 8], [3, 8]
];
const COLS = [
  [9, 4], [2, 6, 2], [8, 1], [3, 2], [3, 3],
  [3, 4], [3, 3], [5], [3, 5], [3, 5],
  [2, 2, 3], [2, 2, 2], [1, 4, 2], [1, 1, 3, 1, 2], [1, 5, 2]
];

const solved = solvePuzzle(ROWS, COLS, { deadlineMs: 5000 });
ok('真实题求解成功', solved.status === 'solved', { status: solved.status, reason: solved.reason });
ok('真实题唯一解', solved.solutions === 1, { solutions: solved.solutions });
ok('真实题纯逻辑可解', solved.logicOnly === true, { logicOnly: solved.logicOnly });
ok('真实题求解够快（< 50ms）', solved.ms < 50, { ms: solved.ms });

if (solved.grid) {
  const back = cluesFromGrid(solved.grid, ROWS.length, COLS.length);
  eq('解反推的行线索与输入一致', back.rowClues, ROWS);
  eq('解反推的列线索与输入一致', back.colClues, COLS);

  const rowsText = [];
  for (let r = 0; r < ROWS.length; r++) {
    let s = '';
    for (let c = 0; c < COLS.length; c++) s += solved.grid[r * COLS.length + c] === BLACK ? '1' : '0';
    rowsText.push(s);
  }
  ok('解与已知答案一致', JSON.stringify(rowsText) === JSON.stringify([
    '110000000111110', '111000001111000', '101000001100011', '111011101000000',
    '111111100000011', '111111100000011', '111100000000111', '111000000000101',
    '111000000001111', '000111000011100', '000111111110000', '100011111100000',
    '100001111110000', '110000011111111', '111000011111111'
  ]), { rowsText });
}

/* ---------------- 多解 / 矛盾 / 非法 ---------------- */

const multi = solvePuzzle([[1], [1]], [[1], [1]], { deadlineMs: 3000 });
ok('多解题能识别为 multi 或 solved', multi.status === 'multi' || multi.status === 'solved', { s: multi.status });
ok('多解题给出网格', !!multi.grid);

const bad = solvePuzzle([[5], [5], [5]], [[1], [1], [1]], { deadlineMs: 1000 });
ok('超宽线索判为 invalid', bad.status === 'invalid', { s: bad.status, r: bad.reason });

/* ---------------- 错线索定位 ---------------- */

// 把第 14 列（索引 13）的线索读错：漏掉最上面那个 1
const brokenCols = COLS.map((c, i) => (i === 13 ? [3, 1, 2] : c));
const broken = solvePuzzle(ROWS, brokenCols, { deadlineMs: 5000 });
ok('读错一列后无解', broken.status === 'contradiction', { s: broken.status });

const suspects = diagnose(ROWS, brokenCols, { deadlineMs: 800 });
ok('diagnose 能定位到列 14', suspects.some((s) => s.type === 'col' && s.index === 13), { suspects });

const fix = suggestClue(ROWS, brokenCols, 'col', 13, { deadlineMs: 2000 });
ok('suggestClue 不给错误建议（要么 null 要么等于真值）',
  fix === null || JSON.stringify(fix) === JSON.stringify([1, 1, 3, 1, 2]), { fix });

/* ---------------- 网格线拟合 ---------------- */

// 16 条线，步长 48.3，模拟 999×961 截图里从 x=205 到 x=930
const trueLines = [];
for (let i = 0; i < 16; i++) trueLines.push(205 + i * 48.3);
const fit = fitEquidistant(trueLines);
ok('等距拟合命中 16 条线', fit && fit.count === 16, { count: fit && fit.count });
ok('等距拟合步长正确', fit && Math.abs(fit.step - 48.3) < 0.6, { step: fit && fit.step });

// 混进线索区外框（x=30，距离网格线 175px，不是格宽的整数倍）
const withFrame = [30, ...trueLines];
const fit2 = fitEquidistant(withFrame);
ok('外框线不干扰拟合', fit2 && fit2.count === 16 && Math.abs(fit2.start - 205) < 1, {
  count: fit2 && fit2.count,
  start: fit2 && fit2.start
});

// 中间漏检一条线也要能补回来
const holey = trueLines.filter((_, i) => i !== 7);
const fit3 = fitEquidistant(holey);
ok('漏检一条线能插值补回', fit3 && fit3.count === 16, { count: fit3 && fit3.count });

/* ---------------- 弱线索快速失败 ---------------- */

// 50×50 每条线都是 10 个「1」：排布数上亿，靠搜索不可能解出来，
// 应当立刻判定 weak 而不是卡满 deadline
const weakRows = Array.from({ length: 50 }, () => [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
const weakCols = Array.from({ length: 50 }, () => [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
const weakRes = solvePuzzle(weakRows, weakCols, { deadlineMs: 2000, maxSolutions: 1 });
ok('海量排布的弱线索判定为 weak', weakRes.status === 'weak', { status: weakRes.status });
ok('弱线索快速失败不等到超时', weakRes.ms < 600, { ms: weakRes.ms });
ok('弱线索原因里带排布数', /排布/.test(weakRes.reason || ''), { reason: weakRes.reason });

/* ---------------- 二值化 ---------------- */

// 白色背景 + 一条黑色竖线：Otsu 应把阈值落在两极之间
const w = 40;
const h = 20;
const gray = new Uint8Array(w * h).fill(250);
for (let y = 0; y < h; y++) gray[y * w + 20] = 10;
const t = otsu(gray);
ok('Otsu 阈值不高估白底', t < 200, { t });
const mask = binarize(gray, t);
ok('二值化后竖线位置为墨', mask[10 * w + 20] === 1 && mask[10 * w + 19] === 0);

/* ---------------- 浅色网格 / App 截图风格 ---------------- */

// 模拟数织 App 截图：极浅灰网格线、几乎无外框、上方顶栏、线索数字是深灰块。
// 数字用实心块代替（本用例只验证几何与切块，不验字形），顶栏块用来验裁剪。
function makeAppShot({ cols = 8, rows = 8, step = 25, x0 = 60, y0 = 120 } = {}) {
  const w = x0 + cols * step + 20;
  const h = y0 + rows * step + 20;
  const g = new Uint8Array(w * h).fill(248);
  const put = (x, y, val) => {
    if (x >= 0 && y >= 0 && x < w && y < h) g[y * w + x] = val;
  };
  const block = (x, y, rw, rh, val) => {
    for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) put(x + i, y + j, val);
  };
  // 网格线：只比底色暗 15，Otsu 会直接丢掉，必须靠 darkBinarize 兜住
  for (let c = 0; c <= cols; c++) block(Math.round(x0 + c * step), y0, 1, rows * step, 233);
  for (let r = 0; r <= rows; r++) block(x0, Math.round(y0 + r * step), cols * step, 1, 233);
  // 列线索：第 c 列有 1+(c%3) 个数字，从贴网格侧往上一路排
  for (let c = 0; c < cols; c++) {
    const n = 1 + (c % 3);
    for (let k = 0; k < n; k++) block(x0 + c * step + 8, y0 - 22 - k * 20, 9, 10, 70);
  }
  // 行线索：第 r 行有 1+(r%2) 个数字
  for (let r = 0; r < rows; r++) {
    const n = 1 + (r % 2);
    for (let k = 0; k < n; k++) block(x0 - 22 - k * 20, y0 + r * step + 8, 9, 10, 70);
  }
  // 顶栏：横跨最左几列，与最近一个数字间隔 38px，应当被列线索裁剪甩掉
  for (let c = 0; c < 4; c++) block(x0 + c * step + 8, 8, 9, 10, 70);
  return { gray: g, w, h };
}

const shot = makeAppShot();
const shotRes = analyzeImage(shot.gray, shot.w, shot.h);
ok('App 风格截图能识别出网格', shotRes.ok === true, { reason: shotRes.reason });
if (shotRes.ok) {
  eq('App 风格截图 8×8', [shotRes.grid.cols, shotRes.grid.rows], [8, 8]);
  ok('浅色网格走 dark 判据', shotRes.mode === 'dark', { mode: shotRes.mode });
  const wantCols = Array.from({ length: 8 }, (_, c) => 1 + (c % 3));
  const wantRows = Array.from({ length: 8 }, (_, r) => 1 + (r % 2));
  eq('列线索条数正确', shotRes.colBoxes.map((b) => b.length), wantCols);
  eq('行线索条数正确', shotRes.rowBoxes.map((b) => b.length), wantRows);
  ok('顶栏文字被裁掉（最左列不含 y<40 的块）',
    shotRes.colBoxes[0].every((b) => b.y > 40), { boxes: shotRes.colBoxes[0] });
}

// 线索带不能让开太多：数字紧贴网格线时仍要能被切到
const tight = makeAppShot({ y0: 120 });
for (let c = 0; c < 8; c++) {
  // 把每列最下面那个数字往下挪，底边贴到网格线上
  const y = 120 - 12;
  for (let j = 0; j < 10; j++) for (let i = 0; i < 9; i++) tight.gray[(y + j) * tight.w + 60 + c * 25 + 8 + i] = 70;
}
const tightRes = analyzeImage(tight.gray, tight.w, tight.h);
ok('紧贴网格线的数字仍被计入', tightRes.ok === true && tightRes.colBoxes.every((b, c) => b.length >= 1 + (c % 3)),
  { ok: tightRes.ok, counts: tightRes.ok ? tightRes.colBoxes.map((b) => b.length) : null });

/* ---------------- darkBinarize / 断线容忍 ---------------- */

const dw = 30;
const dh = 10;
const darkGray = new Uint8Array(dw * dh).fill(250);
for (let y = 0; y < dh; y++) {
  darkGray[y * dw + 10] = 240; // 只比底色暗 10，超过 delta 判据
  darkGray[y * dw + 20] = 200;
}
const dm = darkBinarize(darkGray, dw, dh);
ok('darkBinarize 过阈值位置为墨', dm[5 * dw + 20] === 1);
ok('darkBinarize 保留略暗的线', dm[5 * dw + 10] === 1);

// 一条竖线在中间断 3px：gapMax=3 应视为连续，gapMax=0 应断成两段
const gw = 20;
const gh = 20;
const gm = new Uint8Array(gw * gh);
for (let y = 0; y < gh; y++) {
  if (y >= 8 && y < 11) continue;
  gm[y * gw + 5] = 1;
}
const joined = lineSpans(gm, gw, gh, 'v', 3)[5];
const split = lineSpans(gm, gw, gh, 'v', 0)[5];
ok('gapMax=3 跨过 3px 断口', joined.len === 20, { len: joined.len });
ok('gapMax=0 时断口不跨', split.len < 20, { len: split.len });

/* ---------------- 结果 ---------------- */

console.log(`\nnonogram-scan core：${pass} 通过，${fail.length} 失败`);
if (fail.length) {
  for (const f of fail) console.log('  ✗ ' + f);
  process.exit(1);
}
if (solved.grid) {
  console.log('\n真实题解：');
  for (let r = 0; r < ROWS.length; r++) {
    let s = '';
    for (let c = 0; c < COLS.length; c++) s += solved.grid[r * COLS.length + c] === BLACK ? '█' : '·';
    console.log('  ' + s);
  }
  console.log(`\n求解耗时 ${solved.ms.toFixed(2)}ms`);
}
