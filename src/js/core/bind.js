/**
 * 声明式绑定：把 HTML 里的控件和 createStore 连起来，一个函数搞定「读 / 写 / 回填 / 联动」。
 *
 * 页面里只需要在控件上标一下键名，不用再写 forEach + addEventListener + 回填这一套：
 *
 *   <select data-bind="paper">…</select>
 *   <input type="range" data-bind="cols" min="4" max="16">
 *   <button data-bind="unit" data-bind-value="word">词组</button>
 *   <span data-bind-label="cols" data-bind-unit=" 格"></span>
 *
 * 兼容旧写法：`data-set` / `data-val` 与上面等价，所以历史页面不必改 HTML 就能接入。
 *
 * 职责边界：只做「控件 ↔ 值」，不判断这个值该不该显示、该不该禁用——那是页面自己的业务；
 * 需要按另一个键联动显隐，交给 store.effect() 或在 onChange 里处理。
 */

const KEY_ATTRS = ['data-bind', 'data-set', 'data-seg'];
const VAL_ATTRS = ['data-bind-value', 'data-val', 'data-value'];
// 标签只在「不是控件」的元素上找：copybook 的 data-val 在按钮上是「选哪个值」，
// pinyin 的 data-val 在 span 上才是「显示这个值」，不区分会把按钮文字冲掉
const LABEL_SELECTOR = '[data-bind-label],[data-val-for],[data-val]:not([data-bind]):not([data-set]):not([data-seg])';

const keyOf = (el) => el.dataset.bind ?? el.dataset.set ?? el.dataset.seg ?? null;
const valOf = (el) => el.dataset.bindValue ?? el.dataset.val ?? el.dataset.value ?? null;
const labelKeyOf = (el) => el.dataset.bindLabel ?? el.dataset.valFor ?? el.dataset.val ?? null;

/** 控件当前值：类型不同，取值方式也不同 */
function readValue(el, store, key) {
  const cur = store.get(key);
  if (el.tagName === 'BUTTON') {
    const raw = valOf(el);
    // 值类型跟着 state 走：state 里是数字就转数字，是布尔就转布尔，
    // 免得 '2' 和 2 在回填高亮时对不上
    if (typeof cur === 'number') return Number(raw);
    if (typeof cur === 'boolean') return raw === 'true';
    return raw;
  }
  if (el.type === 'checkbox') return el.checked;
  // 数字来源：原生数字控件、标了 data-num 的下拉（值是数字字符串）、state 本身就是数字
  if (el.type === 'range' || el.type === 'number' || el.hasAttribute('data-num') || typeof cur === 'number') {
    const n = Number(el.value);
    return Number.isFinite(n) ? n : 0;
  }
  return el.value;
}

export function bindAll(root, store, opts = {}) {
  const scope = root || document;
  const activeClass = opts.activeClass || 'is-active';
  const format = opts.format || {};
  const onChange = opts.onChange || null;
  const ctl = new AbortController();
  const { signal } = ctl;

  const controls = [...scope.querySelectorAll('[data-bind],[data-set],[data-seg]')];
  const labels = [...scope.querySelectorAll(LABEL_SELECTOR)];

  /* ---------- 无障碍：label 关联、滑块读数、按钮组语义 ---------- */

  const seenKeys = new Map();
  for (const el of controls) {
    const key = keyOf(el);
    if (!key) continue;
    seenKeys.set(key, (seenKeys.get(key) || 0) + 1);
    if (!el.id) el.id = `bind-${key}${seenKeys.get(key) > 1 ? '-' + seenKeys.get(key) : ''}`;
    const prev = el.previousElementSibling;
    if (prev && prev.tagName === 'LABEL' && !prev.hasAttribute('for')) prev.setAttribute('for', el.id);
    if (!el.hasAttribute('aria-label')) {
      if (el.title) el.setAttribute('aria-label', el.title);
      else if (prev && prev.tagName === 'LABEL') el.setAttribute('aria-label', (prev.textContent || '').trim());
    }
    // 一组按钮（分段开关）在语义上是一个 radiogroup，读屏才说得清「一组里选一个」
    if (el.tagName === 'BUTTON' && valOf(el) !== null) {
      const box = el.parentElement;
      if (box && !box.getAttribute('role')) {
        box.setAttribute('role', 'group');
        const cap = box.previousElementSibling;
        if (cap && cap.tagName === 'LABEL' && !box.hasAttribute('aria-label')) {
          box.setAttribute('aria-label', (cap.textContent || '').trim());
        }
      }
    }
  }

  /* ---------- 值回填 ---------- */

  function sync() {
    for (const el of controls) {
      const key = keyOf(el);
      if (!key) continue;
      const v = store.get(key);
      if (el.tagName === 'BUTTON') {
        const on = String(v) === String(valOf(el));
        el.classList.toggle(activeClass, on);
        el.setAttribute('aria-pressed', on ? 'true' : 'false');
      } else if (el.type === 'checkbox') {
        el.checked = !!v;
      } else if (el.type === 'text' || el.type === 'search' || el.tagName === 'TEXTAREA') {
        // 正在输入就別打断光标；其余情况跟随 state
        if (document.activeElement !== el) el.value = v == null ? '' : v;
      } else if (el.tagName === 'SELECT') {
        const s = String(v);
        el.value = s;
        // 选项可能还没建出来（异步加载的下拉），这时别把值改掉
        if (el.selectedIndex < 0 && el.options.length) el.selectedIndex = 0;
      } else {
        el.value = v == null ? '' : v;
      }
    }
    for (const el of labels) {
      const key = labelKeyOf(el);
      if (!key) continue;
      const fn = format[key];
      const v = store.get(key);
      el.textContent = typeof fn === 'function' ? fn(v, store) : `${v}${el.dataset.bindUnit ?? el.dataset.unit ?? ''}`;
    }
  }

  /* ---------- 事件：控件 → state ---------- */

  function commit(el, key) {
    const next = readValue(el, store, key);
    if (Object.is(store.get(key), next)) return;
    store.set(key, next);
    if (onChange) onChange(key, next, el);
    // 值类型可能和控件上写的不一样（'2' -> 2），回填一次让高亮/选中态同步
    sync();
  }

  for (const el of controls) {
    const key = keyOf(el);
    if (!key) continue;
    if (el.tagName === 'BUTTON') {
      el.addEventListener('click', () => commit(el, key), { signal });
      continue;
    }
    const ev = el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(ev, () => commit(el, key), { signal });
  }

  // state → 控件：只订一次，批量改值（场景预设）也只回填一遍
  const off = store.subscribe(() => sync());
  sync();

  return {
    sync,
    dispose() {
      off();
      ctl.abort();
    },
  };
}

/**
 * 只看不绑：读一批键当前的值，用于「渲染前抓一份配置」的场合。
 * 传 keys 就只取这些，不传取全部。
 */
export function snapshot(store, keys) {
  if (!keys) return store.get();
  const out = {};
  for (const k of keys) out[k] = store.get(k);
  return out;
}