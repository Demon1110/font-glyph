/**
 * 本机字体选择弹窗
 *
 * 五个页面都要「挑一款系统里已装的字体」：DNA 识别、风格雷达、图标拆 SVG、
 * 反混淆的比对基准、以及字体来源装配里的「本机字体」按钮。原来长在
 * tools/font-source.js 里，随文件一起归到 UI 层。
 *
 * 用法：
 *   const f = await openLocalFontPicker();   // 取消返回 null
 *   if (f) { const font = await readLocalFont(f); }
 *
 * 列表只读一次，之后走内存缓存（`navigator.fonts.query` 一次就够）。
 */

import { escHtml, toastLazy } from '../core/dom.js';
import { setScrollLock } from '../core/scroll-lock.js';
import { listLocalFonts } from '../font/source.js';

let pickerPromise = null;
let pickerCache = null;

const fmt = (n) => Number(n || 0).toLocaleString('en-US');

export function openLocalFontPicker() {
  if (pickerPromise) return pickerPromise;

  pickerPromise = new Promise((resolve) => {
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `
      <div class="modal-backdrop" data-close></div>
      <div class="modal-body lf-picker" role="dialog" aria-modal="true">
        <button class="modal-close" type="button" data-close aria-label="关闭">×</button>
        <div class="modal-head" style="display:block">
          <div class="modal-title">本机字体</div>
          <div class="modal-sub" id="lfCount">读取中…</div>
        </div>
        <div class="local-search-wrap">
          <input class="local-search" id="lfSearch" placeholder="搜索字体名 / 家族名，如 雅黑、宋、Kai">
          <div class="local-filters">
            <button class="lf-chip is-active" data-filter="all" type="button">全部</button>
            <button class="lf-chip" data-filter="cjk" type="button">中文字体</button>
            <button class="lf-chip" data-filter="latin" type="button">英文字体</button>
          </div>
        </div>
        <div class="modal-scroll">
          <div class="local-font-list" id="lfList"></div>
        </div>
      </div>`;
    document.body.appendChild(modal);
    setScrollLock('lf-picker', true);

    const listEl = modal.querySelector('#lfList');
    const searchEl = modal.querySelector('#lfSearch');
    const countEl = modal.querySelector('#lfCount');
    let all = [];
    let filter = 'all';

    const close = (val) => {
      modal.remove();
      setScrollLock('lf-picker', false);
      pickerPromise = null;
      resolve(val || null);
    };

    modal.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) close(null);
    });
    document.addEventListener('keydown', function onEsc(e) {
      if (e.key !== 'Escape') return;
      document.removeEventListener('keydown', onEsc);
      close(null);
    });

    const render = () => {
      const q = searchEl.value.trim().toLowerCase();
      const rows = all.filter((f) => {
        if (filter === 'cjk' && !f._cjk) return false;
        if (filter === 'latin' && f._cjk) return false;
        if (!q) return true;
        return `${f._zh} ${f.family} ${f.postscriptName} ${f.fullName}`.toLowerCase().includes(q);
      }).slice(0, 300);
      countEl.textContent = `共 ${fmt(all.length)} 个字体${rows.length < all.length ? ` · 当前列出 ${fmt(rows.length)} 个` : ''}`;
      listEl.innerHTML = rows.map((f) =>
        `<button class="local-item" data-i="${all.indexOf(f)}" type="button">
          <span class="lf-name">${escHtml(f._zh || f.family)}</span>
          <span class="lf-style">${escHtml(f.family)} · ${escHtml(f.style || 'Regular')}</span>
          <span class="lf-ps">${escHtml(f.postscriptName)}</span>
        </button>`).join('') || '<div class="lf-empty">没有匹配的字体</div>';
    };

    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.local-item');
      if (!btn) return;
      const f = all[Number(btn.dataset.i)];
      if (f) close(f);
    });
    searchEl.addEventListener('input', render);
    modal.querySelector('.local-filters').addEventListener('click', (e) => {
      const chip = e.target.closest('.lf-chip');
      if (!chip) return;
      filter = chip.dataset.filter;
      modal.querySelectorAll('.lf-chip').forEach((c) => c.classList.toggle('is-active', c === chip));
      render();
    });

    (async () => {
      try {
        all = pickerCache || (pickerCache = await listLocalFonts());
        countEl.textContent = `共 ${fmt(all.length)} 个字体`;
        render();
        searchEl.focus();
      } catch (err) {
        countEl.textContent = err.message || '读不到本机字体列表';
        toastLazy('这个浏览器不给读本机字体，请改用「选择文件」', true, 3200);
      }
    })();
  });

  return pickerPromise;
}