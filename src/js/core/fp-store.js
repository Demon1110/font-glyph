/**
 * 指纹缓存：IndexedDB 里存 Float32Array / Uint8Array 这类结构，键是字符串。
 *
 * 只服务于「算一次要好几秒」的东西：查字的候选索引（6000+ 字渲染一遍要几秒）、
 * 内置字体的 DNA。数据不敏感，随时可清，所以不做版本迁移——库名带版本号，
 * 结构变了就换一个名字，老库留着不管。
 */

const DB_NAME = 'font-glyph-profile';
const DB_VER = 1;
const STORE = 'entries';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('当前环境没有 IndexedDB')); return; }
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 打不开'));
  });
  // 打开失败就把 promise 丢掉，下次还能重试（隐私模式下会一直失败，别把状态钉死）
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function tx(mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    try { result = fn(store); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export function idbGet(key) {
  return tx('readonly', (s) => s.get(key)).catch(() => undefined);
}

export function idbSet(key, value) {
  return tx('readwrite', (s) => s.put(value, key)).catch(() => false);
}

export function idbDel(key) {
  return tx('readwrite', (s) => s.delete(key)).catch(() => false);
}

export async function idbClear() {
  const db = await openDB().catch(() => null);
  if (!db) return false;
  return new Promise((resolve) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).clear();
    t.oncomplete = () => resolve(true);
    t.onerror = () => resolve(false);
  });
}

export async function idbKeys() {
  return tx('readonly', (s) => s.getAllKeys()).catch(() => []);
}