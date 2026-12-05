/**
 * 字典数据：按码点高字节切成 256 字一片（data/dict/60.json = U+6000~U+60FF），
 * 查一个字只拉一片；繁体、异体先经 alias.json 指回正字。
 * 查看器和字帖共用这一个实现，缓存策略只有一份。
 */

import { SITE_ROOT } from './paths.js';

export class DictStore {
  constructor({ url = `${SITE_ROOT}data/dict/`, ver = '1' } = {}) {
    this.url = url;
    this.ver = ver;
    this.shards = new Map();   // 分片号 -> Promise<条目表>
    this._alias = null;        // 别名表，整个会话只拉一次
  }

  /** 取某个码点所在的分片；缓存里存的是 Promise，同片并发查也只发一次请求 */
  shard(cp) {
    const hi = (cp >> 8).toString(16).padStart(2, '0');
    const hit = this.shards.get(hi);
    if (hit) return hit;

    const p = fetch(`${this.url}${hi}.json?v=${this.ver}`, { cache: 'force-cache' })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    this.shards.set(hi, p);
    return p;
  }

  /** 繁简 / 异体别名表 */
  alias() {
    if (!this._alias) {
      this._alias = fetch(`${this.url}alias.json?v=${this.ver}`, { cache: 'force-cache' })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);
    }
    return this._alias;
  }

  /** 查一个字：返回 { entry, cp }（cp 是真正命中的码点，走了别名时和入参不同），查不到返回 null */
  async entry(cp) {
    const key = cp.toString(16).toUpperCase().padStart(4, '0');
    const shard = await this.shard(cp);
    if (shard && shard[key]) return { entry: shard[key], cp };

    const alias = await this.alias();
    const target = alias && alias[key];
    if (!target) return null;

    const tcp = parseInt(target, 16);
    const tshard = await this.shard(tcp);
    return tshard && tshard[target] ? { entry: tshard[target], cp: tcp } : null;
  }
}