/**
 * 极简响应式状态容器 —— 只做「值变了通知谁」，不碰 DOM。
 *
 * 三种用法：
 *   1. 配置项：createStore(DEFAULTS, { persist: localPersist('copybook:v1') })
 *   2. 页面状态：选中集合、字体加载中、当前页……同一个 store 复用同一套通知机制
 *   3. 派生值：derive(() => get('cols') * 2)，读的时候自动记依赖，写的时候自动重算
 *
 * 设计上的三条约定：
 *   - get() 不带参数返回快照副本，改它不影响 store；需要原对象（比如喂给绘制函数）用 peek()
 *   - batch(fn) 期间的所有写入合并成一次通知，避免「改五个键触发五次重绘」
 *   - effect(fn) 只依赖它真正读过的键，没读过的键变化不会惊动它
 */

const TRACK = { effect: null };

/**
 * @param {object} initial 默认值，同时充当「允许出现的键」白名单
 * @param {object} [opts]
 * @param {number} [opts.version=1] 持久化版本号，跟存储里的对不上就走 migrate
 * @param {(data:object, from:number)=>object} [opts.migrate] 老数据升级函数
 * @param {{get:Function,set:Function}} [opts.persist] 持久化适配器，不传就不落盘
 * @param {number} [opts.debounce=150] 落盘合并窗口（毫秒）
 */
export function createStore(initial, opts = {}) {
  const defaults = { ...initial };
  const data = { ...initial };
  const deps = new Map();       // key -> Set<effectRecord>
  const subs = new Set();       // (changedKeys, snapshot) => void
  const version = opts.version || 1;
  const persist = opts.persist || null;
  const debounce = opts.debounce == null ? 150 : opts.debounce;

  let batchDepth = 0;
  let flushing = false;
  let writeTimer = 0;
  const dirty = new Set();
  const queue = new Set();

  /* ---------- 依赖追踪 ---------- */

  function track(key) {
    const e = TRACK.effect;
    if (!e) return;
    e.keys.add(key);
    let set = deps.get(key);
    if (!set) deps.set(key, (set = new Set()));
    set.add(e);
  }

  function dropDeps(e) {
    for (const k of e.keys) {
      const set = deps.get(k);
      if (set) set.delete(e);
    }
    e.keys.clear();
  }

  function runEffect(e) {
    if (e.dead) return;
    dropDeps(e);
    const prev = TRACK.effect;
    TRACK.effect = e;
    try {
      e.fn();
    } finally {
      TRACK.effect = prev;
    }
  }

  function schedule(e) {
    queue.add(e);
    if (batchDepth === 0 && !flushing) flush();
  }

  function flush() {
    flushing = true;
    try {
      // effect 里再写值会往 queue 里续，循环取到空为止
      while (queue.size) {
        const e = queue.values().next().value;
        queue.delete(e);
        runEffect(e);
      }
    } finally {
      flushing = false;
    }
  }

  /* ---------- 持久化 ---------- */

  function writeNow() {
    writeTimer = 0;
    if (!persist) return;
    try {
      persist.set({ v: version, d: { ...data } });
    } catch (e) {
      /* 隐私模式 / 配额满：存不下就算了，不影响页面 */
    }
  }

  function persistSoon() {
    if (!persist) return;
    if (debounce <= 0) { writeNow(); return; }
    if (writeTimer) return;
    writeTimer = setTimeout(writeNow, debounce);
  }

  function restore() {
    if (!persist) return;
    let saved;
    try {
      saved = persist.get();
    } catch (e) {
      return;
    }
    if (!saved || typeof saved !== 'object') return;
    let payload = saved.d && typeof saved.d === 'object' ? saved.d : saved;
    const from = saved.d ? saved.v : 0;
    if (from !== version && typeof opts.migrate === 'function') {
      try {
        payload = opts.migrate({ ...payload }, from) || payload;
      } catch (e) {
        payload = null;
      }
    }
    if (!payload || typeof payload !== 'object') return;
    // 只认初始值里有的键：旧版本删掉的键、别处塞进来的垃圾都不进内存
    for (const k of Object.keys(defaults)) {
      if (payload[k] !== undefined) data[k] = payload[k];
    }
  }

  /* ---------- 对外接口 ---------- */

  function get(key) {
    if (key === undefined) {
      // 快照：读全部但只记「整体」依赖，用 subscribe 更合适
      return { ...data };
    }
    track(key);
    return data[key];
  }

  /** 原对象引用：喂给绘制函数时用，调用方不得改它 */
  function peek() {
    return data;
  }

  function notifyKey(key) {
    dirty.add(key);
    const set = deps.get(key);
    // 必须先拷一份：effect 跑起来会先退订再重新订阅自己，
    // 直接遍历原集合会「删了又加」被迭代器再访问一遍，进而无限重跑
    if (set) for (const e of [...set]) schedule(e);
  }

  function flushSubs() {
    if (!subs.size || !dirty.size) { dirty.clear(); return; }
    const keys = [...dirty];
    dirty.clear();
    const snapshot = { ...data };
    for (const fn of [...subs]) {
      try { fn(keys, snapshot); } catch (e) { console.error(e); }
    }
  }

  function set(key, value) {
    if (Object.is(data[key], value)) return value;
    data[key] = value;
    notifyKey(key);
    if (batchDepth === 0) { flushSubs(); persistSoon(); }
    return value;
  }

  function patch(obj) {
    return batch(() => {
      const changed = [];
      for (const k of Object.keys(obj)) {
        if (Object.is(data[k], obj[k])) continue;
        data[k] = obj[k];
        notifyKey(k);
        changed.push(k);
      }
      return changed;
    });
  }

  function batch(fn) {
    batchDepth++;
    try {
      return fn();
    } finally {
      batchDepth--;
      if (batchDepth === 0) {
        flush();
        flushSubs();
        persistSoon();
      }
    }
  }

  function effect(fn) {
    const e = { fn, keys: new Set(), dead: false };
    runEffect(e);
    return () => {
      e.dead = true;
      dropDeps(e);
    };
  }

  /** 派生值：返回一个 getter，在 effect 里调用会自动记上它读过的键 */
  function derive(fn) {
    return () => fn();
  }

  function subscribe(fn) {
    subs.add(fn);
    return () => subs.delete(fn);
  }

  function reset() {
    return batch(() => patch(defaults));
  }

  function flushWrites() {
    if (writeTimer) { clearTimeout(writeTimer); writeNow(); }
  }

  restore();

  return {
    get, peek, set, patch, batch, effect, derive, subscribe, reset,
    flush: flushWrites,
    defaults: () => ({ ...defaults }),
  };
}

/** localStorage 适配器；key 里带版本号，避免和旧格式混用 */
export function localPersist(key) {
  return {
    get() {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    },
    set(payload) {
      localStorage.setItem(key, JSON.stringify(payload));
    },
    clear() {
      localStorage.removeItem(key);
    },
  };
}