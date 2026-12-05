/**
 * 指纹缓存：IndexedDB 里存 Float32Array / Uint8Array 这类结构，键是字符串。
 *
 * 只服务于「算一次要好几秒」的东西：查字的候选索引（6000+ 字渲染一遍要几秒）、
 * 内置字体的 DNA。数据不敏感，随时可清，所以不做版本迁移——库名带版本号，
 * 结构变了就换一个名字，老库留着不管。
 */

import { createStore } from './idb.js';

const STORE = createStore({ db: 'font-glyph-profile', store: 'entries', version: 1, label: '指纹缓存' });

export function idbGet(key) {
  return STORE.get(key);
}

export function idbSet(key, value) {
  return STORE.set(key, value);
}

export function idbDel(key) {
  return STORE.del(key);
}

export function idbClear() {
  return STORE.clear();
}

export function idbKeys() {
  return STORE.keys();
}