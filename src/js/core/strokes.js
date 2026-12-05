/**
 * 笔顺演示（查看器、字帖共用）
 *
 * 笔顺数据来自 hanzi-writer-data（Arphic Public License，按字一个 JSON），
 * 用到哪个字才去拉哪个，拉过一次就缓存在内存里。笔画本身是 SVG path，
 * 所以放大到投影仪上也不糊；没网或库里没有这个字时给一句提示，不影响页面本身。
 *
 * 演示区里每个笔画有三种状态：已写（实色）、当前笔（强调色）、待写（淡影），
 * 合起来就是一份「逐笔描红」的动图。
 *
 * 弹窗的 DOM 由本模块自己建、自己挂到 body 上，调用方只要有一个按钮，
 * 不用在页面里预先铺一堆标签。
 */

import { mergeMethods } from '../viewer/mixin.js';

const DATA_BASE = 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/';
const VIEW = 1024;
const STEP_MS = 620;

const MODAL_HTML = `
<div class="modal stroke-modal" hidden>
  <div class="modal-backdrop" data-close-stroke></div>
  <div class="modal-body stroke-card" role="dialog" aria-modal="true" aria-labelledby="strokeTitle">
    <button class="modal-close" type="button" aria-label="关闭" data-close-stroke>×</button>
    <div class="modal-head">
      <div>
        <div class="modal-title" id="strokeTitle">笔顺演示</div>
        <div class="modal-sub" data-stroke-sub>逐笔显示，看清起笔、收笔和笔顺</div>
      </div>
    </div>
    <div class="stroke-stage" data-stroke-stage></div>
    <div class="stroke-bar">
      <button class="btn" type="button" data-stroke-prev>上一笔</button>
      <button class="btn is-primary" type="button" data-stroke-play>播放</button>
      <button class="btn" type="button" data-stroke-next>下一笔</button>
      <span class="stroke-count" data-stroke-count>—</span>
    </div>
    <div class="stroke-char" data-stroke-chars hidden></div>
  </div>
</div>`;

export function installStrokes(Target) {
  class StrokeMethods {
    /** 第一次用到时才建弹窗、挂事件，两个页面都不必写死这段标签 */
    _strokeEnsure() {
      if (this.strokeModal) return;
      const box = document.createElement('div');
      box.innerHTML = MODAL_HTML.trim();
      this.strokeModal = box.firstElementChild;
      // 详情弹窗用的是内联 z-index 120，笔顺要压在它上面
      this.strokeModal.style.zIndex = '140';
      document.body.appendChild(this.strokeModal);

      const q = (sel) => this.strokeModal.querySelector(sel);
      this.strokeStage = q('[data-stroke-stage]');
      this.strokeSub = q('[data-stroke-sub]');
      this.strokeCount = q('[data-stroke-count]');
      this.strokePlayBtn = q('[data-stroke-play]');
      this.strokePrevBtn = q('[data-stroke-prev]');
      this.strokeNextBtn = q('[data-stroke-next]');
      this.strokeChars = q('[data-stroke-chars]');

      this.strokeCache = this.strokeCache || new Map();
      this._strokeTimer = 0;
      this._strokeShown = 0;
      this._strokeList = null;

      this.strokeModal.querySelectorAll('[data-close-stroke]').forEach((el) => {
        el.addEventListener('click', () => this.closeStrokes());
      });
      this.strokePlayBtn.addEventListener('click', () => this._strokeTogglePlay());
      this.strokePrevBtn.addEventListener('click', () => this._strokeGo(this._strokeShown - 1));
      this.strokeNextBtn.addEventListener('click', () => this._strokeGo(this._strokeShown + 1));
      this.strokeChars.addEventListener('click', (e) => {
        const b = e.target.closest('[data-stroke-ch]');
        if (b) this.showStrokes(b.dataset.strokeCh);
      });

      // 捕获阶段拦下来：笔顺弹窗开着时，Esc 只关它自己，别把下面的详情弹窗一起关掉，
      // 方向键也不要再让网格去翻字
      document.addEventListener('keydown', (e) => {
        if (!this.strokeModal || this.strokeModal.hidden) return;
        e.stopPropagation();
        if (e.key === 'Escape') this.closeStrokes();
      }, true);
    }

    /** 绑一个触发按钮；重复调用无副作用 */
    _strokeBindButton(el) {
      if (!el || el.dataset.strokeBound) return;
      el.dataset.strokeBound = '1';
      this._strokeEnsure();
      el.addEventListener('click', () => {
        const cp = this.currentDetailCp;
        this.openStrokes(cp ? String.fromCodePoint(cp) : '');
      });
    }

    /**
     * @param {string} ch 要演示的字
     * @param {string[]} [chars] 弹窗底部可切换的字，不给就隐藏那一排（查看器里只演示当前字）
     */
    openStrokes(ch, chars) {
      this._strokeEnsure();
      this.strokeModal.hidden = false;
      document.body.classList.add('modal-open');
      this._strokeChips(chars);
      this.showStrokes(ch);
    }

    closeStrokes() {
      if (!this.strokeModal) return;
      this.strokeModal.hidden = true;
      document.body.classList.remove('modal-open');
      clearInterval(this._strokeTimer);
      this._strokeTimer = 0;
      this.strokePlayBtn.textContent = '播放';
      this._strokeList = null;
    }

    /** 底部那一排字：去重后的前 20 个；没有就整排藏掉 */
    _strokeChips(chars) {
      const list = Array.isArray(chars) ? chars.slice(0, 20) : [];
      this.strokeChars.hidden = !list.length;
      this.strokeChars.innerHTML = list
        .map((ch) => `<button class="stroke-chip" type="button" data-stroke-ch="${ch}">${ch}</button>`)
        .join('');
    }

    async _loadStrokeData(ch) {
      if (this.strokeCache.has(ch)) return this.strokeCache.get(ch);
      const res = await fetch(`${DATA_BASE}${encodeURIComponent(ch)}.json`, { cache: 'force-cache' });
      if (!res.ok) throw new Error('not-found');
      const data = await res.json();
      if (!data || !data.strokes || !data.strokes.length) throw new Error('not-found');
      this.strokeCache.set(ch, data);
      return data;
    }

    async showStrokes(ch) {
      clearInterval(this._strokeTimer);
      this._strokeTimer = 0;
      this.strokePlayBtn.textContent = '播放';
      if (!ch) {
        this.strokeStage.innerHTML = '<div class="stroke-empty">没有可演示的字</div>';
        this.strokeCount.textContent = '—';
        return;
      }
      this.strokeStage.innerHTML = '<div class="stroke-empty">笔画数据读取中…</div>';
      this.strokeSub.textContent = `「${ch}」逐笔演示 · 数据来自 hanzi-writer`;
      this.strokeChars.querySelectorAll('.stroke-chip').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.strokeCh === ch);
      });
      try {
        const data = await this._loadStrokeData(ch);
        this._strokeCurrent = ch;
        this._strokeList = data.strokes;
        this._strokeGo(data.strokes.length, true);
      } catch (e) {
        this._strokeList = null;
        this.strokeCount.textContent = '—';
        this.strokeStage.innerHTML = `<div class="stroke-empty">没找到「${ch}」的笔顺数据<br>` +
          `<span>需要联网；简体常用字的覆盖最好，生僻字和部分繁体可能没有</span></div>`;
      }
    }

    /** 画到第 n 笔：n 是已经写出来的笔数 */
    _strokeGo(n, keepPlaying) {
      const list = this._strokeList;
      if (!list) return;
      const total = list.length;
      const shown = Math.max(0, Math.min(total, n));
      this._strokeShown = shown;
      if (!keepPlaying) {
        clearInterval(this._strokeTimer);
        this._strokeTimer = 0;
        this.strokePlayBtn.textContent = '播放';
      }
      const paths = list.map((d, i) => {
        const cls = i < shown - 1 ? 'done' : i === shown - 1 ? 'now' : 'todo';
        return `<path class="${cls}" d="${d}"/>`;
      }).join('');
      this.strokeStage.innerHTML =
        `<svg viewBox="0 0 ${VIEW} ${VIEW}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect x="0" y="0" width="${VIEW}" height="${VIEW}" fill="#fff"/>` +
        `<path class="stroke-grid" d="M512 40V984M40 512H984"/>` +
        `<g transform="translate(0 900) scale(1 -1)">${paths}</g>` +
        `<text class="stroke-no" x="${VIEW - 40}" y="${VIEW - 40}" text-anchor="end">第 ${shown} 笔 / 共 ${total} 笔</text>` +
        `</svg>`;
      this.strokeCount.textContent = `${shown} / ${total} 笔`;
    }

    _strokeTogglePlay() {
      if (!this._strokeList) return;
      if (this._strokeTimer) {
        clearInterval(this._strokeTimer);
        this._strokeTimer = 0;
        this.strokePlayBtn.textContent = '播放';
        return;
      }
      if (this._strokeShown >= this._strokeList.length) this._strokeGo(0, true);
      this.strokePlayBtn.textContent = '暂停';
      this._strokeTimer = setInterval(() => {
        if (this._strokeShown >= this._strokeList.length) {
          clearInterval(this._strokeTimer);
          this._strokeTimer = 0;
          this.strokePlayBtn.textContent = '重播';
          return;
        }
        this._strokeGo(this._strokeShown + 1, true);
      }, STEP_MS);
    }
  }

  mergeMethods(StrokeMethods, Target);
}