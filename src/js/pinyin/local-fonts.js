/**
 * 本地字体仓库（IndexedDB）。
 * 用户在拼音排版页挑一个 ttf / otf / woff 文件后，把文件本体存进浏览器，
 * 刷新或下次打开时还能接着用——localStorage 装不下几 MB 的字体，所以走 IndexedDB。
 * 记录结构：{ id, name, size, blob, addedAt }
 */

const DB = 'pinyin-local-fonts';
const STORE = 'files';
const VER = 1;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('浏览器不支持 IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB, VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开字体仓库失败'));
  });
  return dbPromise;
}

function tx(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let out;
    try {
      out = fn(store);
    } catch (e) {
      reject(e);
      return;
    }
    t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
    t.onerror = () => reject(t.error || new Error('字体仓库读写失败'));
    t.onabort = () => reject(t.error || new Error('字体仓库操作被中断'));
  }));
}

/** 全部本地字体，按加入时间排序 */
export async function listLocalFonts() {
  try {
    const all = await tx('readonly', (s) => s.getAll());
    return (all || []).sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  } catch (e) {
    return [];
  }
}

/** 存一份字体文件，返回写入后的记录 */
export async function saveLocalFont({ id, name, blob }) {
  const rec = { id, name, size: blob.size, blob, addedAt: Date.now() };
  await tx('readwrite', (s) => s.put(rec));
  return rec;
}

export async function removeLocalFont(id) {
  try {
    await tx('readwrite', (s) => s.delete(id));
  } catch (e) {
    /* 删不掉不影响当前会话继续用内存里的那一份 */
  }
}