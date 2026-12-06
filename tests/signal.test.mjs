// core/signal.js 的 node 断言测试：纯逻辑，不需要浏览器。跑法：npm test
import { createStore } from '../src/js/core/signal.js';

let pass = 0;
const fail = [];
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail.push(name); console.log(`FAIL ${name}${extra ? ' -> ' + JSON.stringify(extra) : ''}`); }
};
const eq = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

/* 1. 基本读写 */
{
  const s = createStore({ a: 1, b: 'x' });
  eq('初始值', s.get(), { a: 1, b: 'x' });
  s.set('a', 2);
  eq('set 后读到新值', s.get('a'), 2);
  eq('快照是副本', (() => { const snap = s.get(); snap.a = 99; return s.get('a'); })(), 2);
  eq('peek 是原对象', s.peek().a, 2);
}

/* 2. 同值不通知 */
{
  const s = createStore({ a: 1 });
  let hits = 0;
  s.subscribe(() => hits++);
  s.set('a', 1);
  s.set('a', 1);
  ok('写同值不触发订阅', hits === 0, hits);
}

/* 3. effect 只依赖读过的键 */
{
  const s = createStore({ a: 1, b: 1 });
  let aRuns = 0;
  s.effect(() => { s.get('a'); aRuns++; });
  eq('effect 初次立即执行', aRuns, 1);
  s.set('b', 5);
  eq('没读过的键不惊动 effect', aRuns, 1);
  s.set('a', 5);
  eq('读过的键变化后重跑', aRuns, 2);
}

/* 4. effect 读到几个键就依赖几个 */
{
  const s = createStore({ a: 1, b: 1, c: 1 });
  let runs = 0;
  s.effect(() => { s.get('a'); s.get('b'); runs++; });
  s.set('c', 9);
  eq('第三个键无关', runs, 1);
  s.set('a', 9);
  eq('a 变化重跑一次', runs, 2);
  s.set('b', 9);
  eq('b 变化重跑一次', runs, 3);
}

/* 5. batch 合并通知 */
{
  const s = createStore({ a: 1, b: 1, c: 1 });
  let runs = 0;
  let subHits = 0;
  let lastKeys = null;
  s.effect(() => { s.get('a'); s.get('b'); s.get('c'); runs++; });
  s.subscribe((keys) => { subHits++; lastKeys = keys; });
  s.batch(() => { s.set('a', 2); s.set('b', 2); s.set('c', 2); });
  eq('batch 内三次写入只重跑一次 effect', runs, 2);
  eq('batch 内三次写入只通知一次', subHits, 1);
  eq('通知里带齐所有变更键', lastKeys.sort(), ['a', 'b', 'c']);
}

/* 6. patch 返回变更键，且忽略未变项 */
{
  const s = createStore({ a: 1, b: 1 });
  const changed = s.patch({ a: 2, b: 1 });
  eq('patch 只报真正变了的键', changed, ['a']);
}

/* 7. effect 里写值不无限循环（自激保护由「同值不通知」保证） */
{
  const s = createStore({ n: 0, clamped: 0 });
  let runs = 0;
  s.effect(() => {
    const n = s.get('n');
    runs++;
    s.set('clamped', Math.min(n, 10));
  });
  s.set('n', 50);
  ok('effect 内写同值不再触发自己', runs === 2, runs);
  eq('派生值正确', s.get('clamped'), 10);
}

/* 8. derive 在 effect 里正确传播依赖 */
{
  const s = createStore({ cols: 6 });
  const double = s.derive(() => s.get('cols') * 2);
  let seen = null;
  s.effect(() => { seen = double(); });
  eq('derive 初值', seen, 12);
  s.set('cols', 8);
  eq('derive 跟随更新', seen, 16);
}

/* 9. 卸载 effect 后不再跑 */
{
  const s = createStore({ a: 1 });
  let runs = 0;
  const off = s.effect(() => { s.get('a'); runs++; });
  s.set('a', 2);
  off();
  s.set('a', 3);
  eq('dispose 之后不再执行', runs, 2);
}

/* 10. reset 回默认值 */
{
  const s = createStore({ a: 1, b: 'x' });
  s.set('a', 9);
  s.reset();
  eq('reset 回到默认', s.get(), { a: 1, b: 'x' });
}

/* 11. 持久化：写盘 + 读回 + 白名单过滤 */
{
  let blob = null;
  const persist = { get: () => blob, set: (p) => { blob = p; } };
  const s1 = createStore({ a: 1, b: 2 }, { persist, debounce: 0 });
  s1.set('a', 7);
  ok('落盘带版本号', blob && blob.v === 1 && blob.d.a === 7, blob);

  // 混进一个没声明过的键，读回来应该被丢掉
  blob.d.junk = 'x';
  const s2 = createStore({ a: 1, b: 2 }, { persist, debounce: 0 });
  eq('读回已知键', s2.get('a'), 7);
  ok('未知键不进内存', s2.get('junk') === undefined);
}

/* 12. 版本不一致走 migrate */
{
  const blob = { v: 1, d: { paper: 'A4' } };
  const persist = { get: () => blob, set: () => {} };
  const s = createStore({ paper: 'A4', paperSize: 'A4' }, {
    persist, version: 2,
    migrate: (data, from) => ({ ...data, paperSize: data.paper }),
  });
  eq('migrate 后的新字段', s.get('paperSize'), 'A4');
}

/* 13. 存储抛错不影响页面 */
{
  const persist = { get: () => { throw new Error('boom'); }, set: () => { throw new Error('boom'); } };
  const s = createStore({ a: 1 }, { persist, debounce: 0 });
  s.set('a', 2);
  eq('存储异常时内存照常工作', s.get('a'), 2);
}

console.log(`\n${pass} passed, ${fail.length} failed`);
if (fail.length) process.exit(1);