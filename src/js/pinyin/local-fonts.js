/**
 * 本地字体仓库（IndexedDB）。
 * 用户在拼音排版页挑一个 ttf / otf / woff 文件后，把文件本体存进浏览器，
 * 刷新或下次打开时还能接着用——localStorage 装不下几 MB 的字体，所以走 IndexedDB。
 * 记录结构：{ id, name, size, blob, addedAt }
 */

import { createStore } from '../core/idb.js';

const STORE = createStore({
  db: 'pinyin-local-fonts', store: 'files', version: 1, keyPath: 'id',
  label: '字体仓库'
});

/** 全部本地字体，按加入时间排序 */
export async function listLocalFonts() {
  const all = await STORE.all();
  return (all || []).sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
}

/** 存一份字体文件，返回写入后的记录 */
export async function saveLocalFont({ id, name, blob }) {
  const rec = { id, name, size: blob.size, blob, addedAt: Date.now() };
  await STORE.tx('readwrite', (s) => s.put(rec));
  return rec;
}

export async function removeLocalFont(id) {
  // 删不掉不影响当前会话继续用内存里的那一份
  await STORE.del(id);
}