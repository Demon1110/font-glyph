/**
 * 工具页的公共骨架
 *
 * 十三个页面原来各写一遍同样的东西：隐藏 input + 按钮点击 + 拖拽高亮 + 扩展名校验 +
 * 内置字库下拉 + 「上次用的那款」记忆。这些收在这里，页面只留自己的业务。
 *
 * 约定：
 *   - 页面自己管 state 与渲染，这里不碰任何页面元素的内容
 *   - 出错一律交给 onError，默认弹提示条
 */

import { escHtml, size, toastLazy } from '../core/dom.js';
import {
  loadLibrary, findFont, fetchBuffer, makeFont, readUpload, readLocalFont, OK_EXT
} from '../font/source.js';
import { openLocalFontPicker } from '../ui/local-font-picker.js';

export function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

/** 工具页的提示条：一律 2.6 秒，错误交给 toastLazy 自己拉长 */
export function toast(msg, isError) {
  toastLazy(msg, isError, 2600);
}

/** 字体扩展名校验，返回给用户看的错误文案；没问题返回空串 */
export function fontExtError(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (OK_EXT.includes(ext)) return '';
  return ext === 'woff2'
    ? 'WOFF2 需要 brotli 解压，请先另存为 ttf / otf / woff'
    : `不支持 .${ext} 文件`;
}

/**
 * 兜底的文件选择：没在页面里预置 input 的老页面用这个。
 * 新页面请用 bindFilePicker + 页内常驻 input（自动化测试点得到）。
 */
export function pickFile(accept = '.ttf,.otf,.woff,.ttc,.otc') {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files && input.files[0]));
    input.click();
  });
}

/**
 * 把「按钮 / 拖拽区 / 隐藏 input」接成一套。
 *
 * input 可以不传：那样点按钮会现开一个文件对话框（老页面的做法）；新页面请传页内常驻
 * 的隐藏 input，自动化测试与拖拽都走同一个入口。
 *
 * @param {object}   opts
 * @param {HTMLInputElement} [opts.input]   页内常驻的隐藏 input
 * @param {Element[]} [opts.buttons]        点了要弹选择框的按钮
 * @param {Element}  [opts.dropZone]        拖拽区（点它等同点按钮）
 * @param {string[]} [opts.exts]            允许的扩展名，不传就不校验（截图页用）
 * @param {Function} opts.onFile            拿到文件，可以是 async
 * @param {Function} [opts.onError]         (msg) => void，默认弹提示条
 */
export function bindFilePicker({ input, buttons = [], dropZone, exts, onFile, onError }) {
  const fail = onError || ((msg) => toastLazy(msg, true, 2600));

  const take = (file) => {
    if (!file) return;
    if (exts) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!exts.includes(ext)) {
        fail(ext === 'woff2'
          ? 'WOFF2 需要 brotli 解压，请先另存为 ttf / otf / woff'
          : `不支持 .${ext} 文件`);
        return;
      }
    }
    Promise.resolve()
      .then(() => onFile(file))
      .catch((e) => fail(e && e.message ? e.message : String(e)));
  };

  const open = () => {
    if (input) input.click();
    else pickFile(exts ? exts.map((e) => '.' + e).join(',') : undefined).then(take);
  };

  buttons.forEach((b) => b && b.addEventListener('click', open));
  if (dropZone) {
    // 图已经摆进拖拽区时，点画布是在挪取字框，不该再弹选择文件
    dropZone.addEventListener('click', (e) => {
      if (e.target.closest('canvas')) return;
      open();
    });
  }

  if (input) {
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      input.value = '';
      take(f);
    });
  }

  if (!dropZone) return;
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('is-over'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('is-over');
    take(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
  });
  // 整页拖拽也接：拖到别处松手，一样当成给这个工具选文件
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    if (dropZone.contains(e.target)) return;
    take(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
  });
}

/** 把内置字体按分类塞进 <select>；filter 返回 true 的才要 */
export function fillLibrary(select, data, filter) {
  const cats = (data.categories || [])
    .map((c) => ({ ...c, fonts: data.fonts.filter((f) => f.cat === c.key && (!filter || filter(f))) }))
    .filter((c) => c.fonts.length);
  const total = cats.reduce((n, c) => n + c.fonts.length, 0);
  if (!total) {
    select.hidden = true;
    return 0;
  }
  select.innerHTML =
    '<option value="">从内置字体库选一款…</option>' +
    cats.map((c) => `<optgroup label="${c.label}（${c.fonts.length}）">${c.fonts
      .map((f) => `<option value="${escHtml(f.path)}">${escHtml(f.name)} · ${fmtNum(f.chars)} 字</option>`)
      .join('')}</optgroup>`).join('');
  select.hidden = false;
  return total;
}

/**
 * 字体来源装配：内置字库下拉 + 本机字体 + 拖入文件。
 *
 * 体检 / 子集 / 印稿三页原来逐行相同，差异都做成选项：
 *   lastKeys      记住上次用的字体（读第一个命中的，写回第一个）
 *   filter        内置库里哪些字体能选（印稿只要篆书 / 金石）
 *   subWithSize   副标题要不要带体积
 *   pickDefault   没记住上次的选择时，默认挑哪一款
 *   onLibrary     清单到位后补自家文案（拿得到数量）
 *   onLibraryFail 清单取不到时怎么提示
 *   onFont        最终拿到字体，交给各页自己的 applyFont
 */
export function createFontSource({
  srcState, select, localBtn, fileBtn, dropZone,
  lastKeys = ['fontviewer:last-font'],
  filter,
  subWithSize = true,
  pickDefault,
  onLibrary,
  onLibraryFail,
  onFont
}) {
  let libData = null;

  const setSrc = (cls, html) => {
    srcState.className = 'src-state' + (cls ? ` ${cls}` : '');
    srcState.innerHTML = html;
  };

  const readLast = () => {
    for (const key of lastKeys) {
      try {
        const v = localStorage.getItem(key);
        if (v) return v;
      } catch (e) { /* 隐私模式下读不到就算了 */ }
    }
    return '';
  };

  const saveLast = (path) => {
    try { localStorage.setItem(lastKeys[0], path); } catch (e) { /* ignore */ }
  };

  async function loadBuiltin(entry) {
    setSrc('', `正在下载「${escHtml(entry.name)}」… <span data-progress>0%</span>`);
    const bar = srcState.querySelector('[data-progress]');
    try {
      const buffer = await fetchBuffer(entry.path, (p) => { if (bar) bar.textContent = `${Math.round(p * 100)}%`; });
      const meta = subWithSize
        ? `${entry.file || entry.name} · ${size(buffer.byteLength)}`
        : `${entry.file || entry.name}`;
      onFont(await makeFont(buffer, entry.name, meta));
      saveLast(entry.path);
    } catch (err) {
      setSrc('is-error', `加载失败：${escHtml(err.message)}`);
    }
  }

  async function useFile(file) {
    if (!file) return;
    setSrc('', `正在解析「${escHtml(file.name)}」…`);
    try {
      onFont(await readUpload(file));
    } catch (err) {
      setSrc('is-error', `解析失败：${escHtml(err.message)}`);
    }
  }

  function loadLibraryList() {
    loadLibrary().then((data) => {
      libData = data;
      const n = fillLibrary(select, data, filter);
      if (onLibrary) onLibrary(data, n, setSrc);
      if (!n) return;
      const want = readLast();
      const entry = (want && findFont(data, want)) || (pickDefault ? pickDefault(data) : null);
      if (entry) {
        select.value = entry.path;
        loadBuiltin(entry);
      }
    }).catch((err) => {
      if (onLibraryFail) onLibraryFail(err, setSrc);
      else select.hidden = true;
    });
  }

  select.addEventListener('change', () => {
    const entry = findFont(libData, select.value);
    if (entry) loadBuiltin(entry);
  });

  if (localBtn) {
    localBtn.addEventListener('click', async () => {
      const f = await openLocalFontPicker();
      if (!f) return;
      setSrc('', `正在解析「${escHtml(f._zh || f.family)}」…`);
      try {
        onFont(await readLocalFont(f));
      } catch (err) {
        setSrc('is-error', `解析失败：${escHtml(err.message)}`);
      }
    });
  }

  if (fileBtn || dropZone) {
    bindFilePicker({
      input: ensureInput(),
      buttons: fileBtn ? [fileBtn] : [],
      dropZone,
      exts: OK_EXT,
      onFile: useFile,
      onError: (msg) => setSrc('is-error', `解析失败：${escHtml(msg)}`)
    });
  }

  return {
    setSrc,
    loadBuiltin,
    useFile,
    loadLibraryList,
    get libData() { return libData; }
  };
}

/**
 * 老页面（体检 / 子集 / 印稿）的按钮是现开文件对话框的老路子。
 * 这里补一个常驻的隐藏 input，让它们和别的页走同一条「input → change」链路，
 * 自动化测试也点得到。
 */
function ensureInput() {
  let input = document.querySelector('input[type="file"][data-page-picker]');
  if (!input) {
    input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    input.dataset.pagePicker = '1';
    input.accept = OK_EXT.map((e) => '.' + e).join(',');
    document.body.appendChild(input);
  }
  return input;
}