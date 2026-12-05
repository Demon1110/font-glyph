/**
 * IndexedDB 小封装。
 *
 * 站内三处用到 IndexedDB：字体指纹缓存、拼音页的本地字体仓库、反混淆的字典缓存。
 * 三处的打开 / 升级 / 事务样板原本各写一遍，只有库名、store 名、是否带 keyPath 不同，
 * 这里收成一份。打开失败不抛到外面，由调用方按「读不到就当成没有」处理。
 */

export function createStore({ db, store, version = 1, keyPath, label = 'IndexedDB' }) {
  let dbPromise = null;

  const open = () => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error(`当前浏览器不支持 ${label}`));
        return;
      }
      const req = indexedDB.open(db, version);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(store)) {
          d.createObjectStore(store, keyPath ? { keyPath } : undefined);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error(`${label}打不开`));
    });
    // 打开失败就把 promise 丢掉，下次还能重试（隐私模式下会一直失败，别把状态钉死）
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  };

  /** 跑一个事务，fn 收到 objectStore；返回值在事务提交后给出 */
  const tx = (mode, fn) => open().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    try { out = fn(s); } catch (e) { reject(e); return; }
    // 请求失败时 result 为 undefined，注意别把 IDBRequest 本身当成结果返回
    t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error || new Error(`${label}读写失败`));
    t.onabort = () => reject(t.error || new Error(`${label}操作被中断`));
  }));

  return {
    open,
    tx,
    get: (key) => tx('readonly', (s) => s.get(key)).catch(() => undefined),
    set: (key, value) => tx('readwrite', (s) => s.put(value, key)).catch(() => false),
    del: (key) => tx('readwrite', (s) => s.delete(key)).catch(() => false),
    all: () => tx('readonly', (s) => s.getAll()).catch(() => []),
    keys: () => tx('readonly', (s) => s.getAllKeys()).catch(() => []),
    clear: () => tx('readwrite', (s) => s.clear()).then(() => true).catch(() => false)
  };
}