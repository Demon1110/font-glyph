/**
 * 浏览器端通用小工具：DOM 查询、HTML 转义、复制、下载、提示条、体积与码点格式化。
 * 两个页面共用，不依赖任何页面状态。
 */

/** document.getElementById 的短写法 */
export const $ = (id) => document.getElementById(id);

/** HTML 转义，拼 innerHTML / 模板字符串时用 */
export function escHtml(s) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => map[c]);
}

/** 字节数转成人看的大小：1536 -> 1.5 KB */
export function size(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** 码点转四到六位大写十六进制：0x4E00 -> 4E00 */
export function hex(cp) {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

/** 去文件名里不能用的字符：空白和保留字符统一换成 -，太长的截掉 */
export function safeName(s, fallback = '字体') {
  return String(s || fallback)
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || fallback;
}

/** 复制文本：优先异步剪贴板，非安全上下文退回 execCommand */
export function copyText(text, onDone, onFail) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(onDone).catch(() => fallbackCopy(text, onDone, onFail));
  } else {
    fallbackCopy(text, onDone, onFail);
  }
}

export function fallbackCopy(text, onDone, onFail) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  if (ok) onDone && onDone();
  else onFail && onFail();
}

/** 触发一次文件下载，URL 用完就释放 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  // 挂进文档再点：Safari / Firefox 对游离的 <a> 不一定认
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 等下载真的开始再撤，立刻 revoke 会存成空文件
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// 每个提示条元素各自记一个定时器，重复弹出时把上一次的收尾顶掉
const toastTimers = new WeakMap();

/** 底部提示条：msg 为空就只收尾 */
export function toast(el, msg, isError, holdMs) {
  if (!el) return;
  clearTimeout(toastTimers.get(el));
  el.textContent = msg;
  el.classList.toggle('is-error', !!isError);
  el.classList.add('is-show');
  const ms = holdMs || (isError ? 3600 : 2000);
  toastTimers.set(el, setTimeout(() => el.classList.remove('is-show'), ms));
}

/**
 * 没有预置 #toast 的页面用这个：第一次弹的时候补一个挂在 body 上，之后复用。
 * 工具页共用同一套提示条，不用每页各写一份建元素的代码。
 */
let lazyToastEl = null;

export function toastLazy(msg, isError, holdMs) {
  if (!lazyToastEl || !lazyToastEl.isConnected) {
    lazyToastEl = document.createElement('div');
    lazyToastEl.className = 'toast';
    document.body.appendChild(lazyToastEl);
  }
  toast(lazyToastEl, msg, isError, holdMs);
}