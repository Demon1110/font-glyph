/**
 * 打字速度测试
 *
 * 计时从第一下按键开始，到时间窗口结束（或者打完整段）为止。
 * 比对是逐字符的：目标串和输入框内容按位对齐，错的位置标红，
 * 但不会挡住继续打——真实打字场景里没人会因为错一个字就停下。
 *
 * 中文输入法要点：composition 期间不比对，compositionend 才把整段
 * 上屏的字算进来，否则拼音字母会被当成错字刷一片红。
 */

import { $ } from '../../core/dom.js';
import { createStore, localPersist } from '../../core/signal.js';
import { bindAll } from '../../core/bind.js';

const ZH = [
  '把一件小事做好，比把十件大事说好更难。',
  '字体是语言的衣裳，也是屏幕上的呼吸。',
  '写代码的时候多想一步，读代码的人就少绕一个弯。',
  '工具的价值不在于功能多，而在于该顺手时它真的顺手。',
  '一页纸能说清的事，不要用十页幻灯片去解释。',
  '慢一点没关系，方向对了就行。',
  '细节不是装饰，细节是靠谱本身。',
  '存档之前先跑一遍，发版之前先回滚一次。',
  '把复杂留给实现，把简单留给使用的人。',
  '不着急下结论，先把数据摆到桌面上。',
  '与其争论风格，不如写两版出来比一比。',
  '文档写得越像人话，被读到的概率就越高。',
  '做减法比做加法更需要判断力。',
  '一个能复现的问题，就已经解决了一半。',
  '好的界面不需要说明书，它会自己教你怎么用。',
  '每天整理一次桌面的人，找东西通常不慌。',
  '别把偶然当成规律，也别把规律当成运气。',
  '先把能确定的部分做完，剩下的自然清楚。',
  '键盘敲得再快，也想不清楚要写什么。',
  '愿意回头改的人，才配得上说已经做完了。'
];

const EN = `the quick brown fox jumps over the lazy dog while the quiet river keeps
moving south past the old mill and the empty field where nothing grows but grass
and a few wild flowers that nobody planted and nobody waters every morning the
same train passes the same bridge carrying people who never look out of the
window because they are already late and thinking about the meeting ahead of
them writing software is mostly reading other people and other code and trying
to understand why a decision made three years ago still makes sense today keep
the change small keep the message clear and keep the tests running because the
only thing worse than a slow answer is a confident wrong one`.replace(/\s+/g, ' ').trim();

const CODE = `const cache = new Map();
function memo(fn) {
  return (n) => {
    if (cache.has(n)) return cache.get(n);
    const v = fn(n);
    cache.set(n, v);
    return v;
  };
}
const fib = memo((n) => (n < 2 ? n : fib(n - 1) + fib(n - 2)));`;

const store = createStore(
  { dur: 30, lang: 'zh' },
  { persist: localPersist('lab:typing:v1'), version: 1 }
);

const input = $('input');
const textEl = $('typeText');

const S = {
  target: '',
  started: false,
  finished: false,
  startAt: 0,
  timer: 0,
  wrong: 0,
  prevLen: 0,
  composing: false,
  spans: []
};

/* ---------- 语料 ---------- */

function pick(pool, n) {
  const out = [];
  let bag = [];
  while (out.join('').length < n) {
    // 洗牌后依次取，一轮取完再洗下一轮，避免同一句连着出现三次
    if (!bag.length) {
      bag = pool.slice();
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    out.push(bag.pop());
  }
  return out.join('');
}

function makeText() {
  const lang = store.get('lang');
  if (lang === 'en') {
    // 从随机位置切一刀，长度按 60 秒的余量给
    const start = Math.floor(Math.random() * Math.max(0, EN.length - 1400));
    return EN.slice(start, start + 1400);
  }
  if (lang === 'code') return CODE;
  return pick(ZH, store.get('dur') * 4 + 60);
}

/* ---------- 渲染 ---------- */

function render(typed) {
  const frag = document.createDocumentFragment();
  S.spans = new Array(S.target.length);
  for (let i = 0; i < S.target.length; i++) {
    const span = document.createElement('span');
    const ch = S.target[i];
    span.textContent = ch === '\n' ? '↵\n' : ch;
    if (i < typed.length) span.className = typed[i] === ch ? 'is-done' : 'is-bad';
    else if (i === typed.length) span.className = 'is-cur';
    frag.appendChild(span);
    S.spans[i] = span;
  }
  textEl.innerHTML = '';
  textEl.appendChild(frag);

  const cur = S.spans[typed.length];
  if (cur) {
    const box = textEl.getBoundingClientRect();
    const r = cur.getBoundingClientRect();
    if (r.top < box.top + 8 || r.bottom > box.bottom - 8) {
      cur.scrollIntoView({ block: 'center' });
    }
  }
}

/* ---------- 统计 ---------- */

function compute(typed, elapsed) {
  let correct = 0;
  let wrongNow = 0;
  const len = Math.min(typed.length, S.target.length);
  for (let i = 0; i < len; i++) {
    if (typed[i] === S.target[i]) correct++;
    else wrongNow++;
  }
  const cpm = elapsed > 0.3 ? Math.round(correct / elapsed * 60) : 0;
  const denom = Math.max(1, typed.length);
  const acc = Math.max(0, Math.round(((denom - Math.max(S.wrong, wrongNow)) / denom) * 100));
  return { correct, wrongNow, cpm, acc: Math.min(100, acc) };
}

function paintStats(typed, elapsed) {
  const { cpm, acc, wrongNow } = compute(typed, elapsed);
  const left = Math.max(0, store.get('dur') - elapsed);
  $('stTime').innerHTML = `${Math.ceil(left)}<small>s</small>`;
  $('stCpm').textContent = String(cpm);
  $('stAcc').innerHTML = `${acc}<small>%</small>`;
  $('stErrLine').textContent = `错误 ${Math.max(S.wrong, wrongNow)} 处`;
  $('bar').style.width = `${Math.min(100, (elapsed / store.get('dur')) * 100)}%`;
}

/* ---------- 流程 ---------- */

function reset(newText = true) {
  clearInterval(S.timer);
  S.timer = 0;
  S.started = false;
  S.finished = false;
  S.startAt = 0;
  S.wrong = 0;
  S.prevLen = 0;
  S.composing = false;
  if (newText) S.target = makeText();
  input.value = '';
  input.disabled = false;
  $('over').hidden = true;
  $('bar').style.width = '0%';
  $('typeHint').textContent = '点下面的输入框开始';
  $('stTime').innerHTML = `${store.get('dur')}<small>s</small>`;
  $('stCpm').textContent = '0';
  $('stAcc').innerHTML = '100<small>%</small>';
  $('stErrLine').textContent = '错误 0 处';
  render('');
}

function finish() {
  if (S.finished) return;
  clearInterval(S.timer);
  S.timer = 0;
  S.finished = true;
  input.disabled = true;

  const typed = input.value.replace(/\r\n/g, '\n');
  const elapsed = Math.max(0.1, (Date.now() - S.startAt) / 1000);
  const { cpm, acc } = compute(typed, elapsed);

  $('rCpm').textContent = String(cpm);
  $('rAcc').textContent = acc + '%';
  $('rErr').textContent = String(S.wrong);
  $('rVerdict').textContent = verdict(cpm, store.get('lang'));
  $('over').hidden = false;
  $('typeHint').textContent = '这一局结束了';
}

function verdict(cpm, lang) {
  if (lang === 'en') {
    const wpm = Math.round(cpm / 5);
    return wpm >= 90 ? `键速约 ${wpm} WPM，职业级`
      : wpm >= 60 ? `键速约 ${wpm} WPM，相当熟练`
        : wpm >= 35 ? `键速约 ${wpm} WPM，日常够用`
          : `键速约 ${wpm} WPM，还能再快`;
  }
  return cpm >= 70 ? `${cpm} 字/分，打字员水平`
    : cpm >= 45 ? `${cpm} 字/分，很熟练`
      : cpm >= 25 ? `${cpm} 字/分，日常够用`
        : `${cpm} 字/分，先把准确率稳住`;
}

function onInput() {
  if (S.finished || S.composing) return;
  const typed = input.value.replace(/\r\n/g, '\n').slice(0, S.target.length);

  if (!S.started && typed.length) {
    S.started = true;
    S.startAt = Date.now();
    $('typeHint').textContent = '计时中…';
    S.timer = setInterval(() => {
      const elapsed = (Date.now() - S.startAt) / 1000;
      paintStats(input.value, elapsed);
      if (elapsed >= store.get('dur')) finish();
    }, 100);
  }

  if (typed.length > S.prevLen) {
    for (let i = S.prevLen; i < typed.length; i++) {
      if (typed[i] !== S.target[i]) S.wrong++;
    }
  }
  S.prevLen = typed.length;

  render(typed);
  if (S.started) paintStats(typed, (Date.now() - S.startAt) / 1000);

  if (typed.length >= S.target.length) finish();
}

/* ---------- 事件 ---------- */

input.addEventListener('input', onInput);
input.addEventListener('compositionstart', () => { S.composing = true; });
input.addEventListener('compositionend', () => {
  S.composing = false;
  onInput();
});
input.addEventListener('paste', (e) => {
  // 粘贴一段就等于跳过测试，直接拦掉
  e.preventDefault();
  $('caretHint').textContent = '粘贴不算，自己打才有成绩';
});

$('restartBtn').addEventListener('click', () => {
  reset(true);
  input.focus();
});

$('againBtn').addEventListener('click', () => {
  reset(true);
  input.focus();
});

textEl.addEventListener('click', () => input.focus());

bindAll(document, store, {
  onChange(key) {
    if (key === 'dur' || key === 'lang') reset(true);
  }
});

reset(true);