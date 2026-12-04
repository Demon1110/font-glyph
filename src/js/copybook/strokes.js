/**
 * 字帖：笔顺演示
 *
 * 笔顺数据来自 hanzi-writer-data（Arphic Public License，按字一个 JSON），
 * 用到哪个字才去拉哪个，拉过一次就缓存在内存里。笔画本身是 SVG path，
 * 所以放大到投影仪上也不糊；没网或库里没有这个字时给一句提示，不影响字帖生成。
 *
 * 演示区里每个笔画有三种状态：已写（实色）、当前笔（强调色）、待写（淡影），
 * 合起来就是一份「逐笔描红」的动图。
 */

import { mergeMethods } from '../viewer/mixin.js';

const DATA_BASE = 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/';
const VIEW = 1024;
const STEP_MS = 620;

/** 标点：和 copybook.js 保持一致的判定 */
const PUNCT_RE = /[\p{P}～]/u;

export function installStrokes(CopybookMaker) {
  class StrokeMethods {
    _bindStrokePanel() {
      const $ = (id) => document.getElementById(id);
      this.strokeModal = $('strokeModal');
      this.strokeStage = $('strokeStage');
      this.strokeSub = $('strokeSub');
      this.strokeCount = $('strokeCount');
      this.strokePlayBtn = $('strokePlay');
      this.strokePrevBtn = $('strokePrev');
      this.strokeNextBtn = $('strokeNext');
      this.strokeChars = $('strokeChars');
      this.strokeCache = new Map();
      this._strokeTimer = 0;
      this._strokeShown = 0;
      this._strokeList = null;

      $('strokeBtn').addEventListener('click', () => this.openStrokes());
      $('strokeClose').addEventListener('click', () => this.closeStrokes());
      this.strokeModal.querySelector('[data-close-stroke]').addEventListener('click', () => this.closeStrokes());
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.strokeModal && !this.strokeModal.hidden) this.closeStrokes();
      });
      this.strokePlayBtn.addEventListener('click', () => this._strokeTogglePlay());
      this.strokePrevBtn.addEventListener('click', () => this._strokeGo(this._strokeShown - 1));
      this.strokeNextBtn.addEventListener('click', () => this._strokeGo(this._strokeShown + 1));
      // 弹窗里列出当前内容的字，点哪个演示哪个
      this.strokeChars.addEventListener('click', (e) => {
        const b = e.target.closest('[data-stroke-ch]');
        if (b) this.showStrokes(b.dataset.strokeCh);
      });
    }

    /** 当前输入里第一个能演示的字 */
    _strokeChar() {
      for (const ch of this.charsInput.value) {
        if (!/\s/.test(ch) && !PUNCT_RE.test(ch)) return ch;
      }
      return '';
    }

    openStrokes(ch) {
      this.strokeModal.hidden = false;
      document.body.classList.add('modal-open');
      this._strokeChips();
      this.showStrokes(ch || this._strokeChar());
    }

    closeStrokes() {
      this.strokeModal.hidden = true;
      document.body.classList.remove('modal-open');
      clearInterval(this._strokeTimer);
      this._strokeTimer = 0;
      this.strokePlayBtn.textContent = '播放';
    }

    /** 弹窗底部那一排字：当前内容里去重的前 20 个字 */
    _strokeChips() {
      const seen = new Set();
      const out = [];
      for (const ch of this.charsInput.value) {
        if (/\s/.test(ch) || PUNCT_RE.test(ch) || seen.has(ch)) continue;
        seen.add(ch);
        out.push(ch);
        if (out.length >= 20) break;
      }
      this.strokeChars.innerHTML = out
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
        this.strokeStage.innerHTML = '<div class="stroke-empty">先在左边输入要练习的字</div>';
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
        this.strokeStage.innerHTML = `<div class="stroke-empty">没找到「${ch}」的笔顺数据<br><span>需要联网；简体常用字的覆盖最好，生僻字和部分繁体可能没有</span></div>`;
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

  mergeMethods(StrokeMethods, CopybookMaker);
}