/**
 * 页面滚动锁。
 *
 * 多个弹窗会同时开着（形近字弹窗上再叠字形详情、查看器里再开本机字体选择器），
 * 各自记「我要不要锁」容易互相把滚动提前恢复掉。这里改成登记制：
 * 谁要锁就带一个名字进来，最后一个撤走才真正恢复，重复调用也不会把页面锁死。
 */

const holders = new Set();
let savedOverflow = '';

function apply() {
  const body = document.body;
  if (!body) return;
  if (holders.size) {
    if (body.style.overflow !== 'hidden') {
      savedOverflow = body.style.overflow;
      body.style.overflow = 'hidden';
    }
  } else if (body.style.overflow === 'hidden') {
    body.style.overflow = savedOverflow;
    savedOverflow = '';
  }
}

/** locked=true 登记占用，false 撤销；同名重复调用是幂等的 */
export function setScrollLock(name, locked) {
  if (locked) holders.add(name);
  else holders.delete(name);
  apply();
}

/** 当前是否还有谁锁着页面（少数需要判断滚动状态的场景用） */
export function isScrollLocked() {
  return holders.size > 0;
}