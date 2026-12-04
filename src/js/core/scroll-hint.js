/**
 * 滚动提示条。
 *
 * 原生滚动条常年挂在右边，视觉上把圆角卡片切开一道口子；直接改成
 * overlay 又太激进（系统滚动条一藏，用户就找不到自己滚到哪了）。
 * 这里的折中是：把原生滚动条藏掉，换成一条只在滚动时浮现的细滑块，
 * 停下 0.9 秒淡出，位置与长度跟真实滚动进度一致——滚的时候有反馈，
 * 不滚的时候画面干净。
 *
 * 三种情况都要覆盖：整页滚动（window）、某个 overflow 容器滚动、
 * 以及容器里滚动但外层页面同时在动（此时提示条要跟着容器重新贴位）。
 *
 * 提示条挂在 body 上、用 fixed 定位，而不是塞进滚动容器里：绝对定位的
 * 子元素在滚动容器内会跟着内容一起滚，托盘就跑了。
 */

const IDLE_MS = 900; // 停手多久后淡出
const MIN_THUMB = 36; // 滑块再短也要能点到
const GAP = 3; // 滑块离容器右边缘的距离

class ScrollHint {
  /**
   * @param {Window|HTMLElement} target 滚动发生的对象
   */
  constructor(target) {
    this.isWindow = target === window;
    this.el = this.isWindow ? document.documentElement : target;
    this.timer = 0;
    this.frame = 0;
    this.dragging = false;
    this.visible = false;

    const box = document.createElement('div');
    box.className = 'scroll-hint';
    box.innerHTML = '<i class="scroll-hint__bar"></i>';
    this.box = box;
    this.bar = box.firstElementChild;
    document.body.appendChild(box);

    this._onScroll = () => this._schedule(true);
    // 外层页面滚动/缩放时，浮层要重新算坐标，但这不算「用户正在滚这个容器」
    this._onOuterScroll = () => {
      if (this.visible) this._schedule(false);
    };

    if (this.isWindow) {
      window.addEventListener('scroll', this._onScroll, { passive: true });
    } else {
      this.el.addEventListener('scroll', this._onScroll, { passive: true });
      window.addEventListener('scroll', this._onOuterScroll, { passive: true });
    }
    window.addEventListener('resize', () => this._schedule(this.visible));
    this._bindDrag();
  }

  /** 目标在视口里的可见矩形；整页滚动时就是视口本身 */
  _geom() {
    if (this.isWindow) {
      return { top: 0, height: window.innerHeight, right: window.innerWidth };
    }
    const r = this.el.getBoundingClientRect();
    return { top: r.top, height: r.height, right: r.right };
  }

  _schedule(show) {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this._paint(show);
    });
  }

  _paint(show) {
    const g = this._geom();
    const clientH = this.isWindow ? window.innerHeight : this.el.clientHeight;
    const scrollH = this.el.scrollHeight;
    const scrollTop = this.isWindow ? window.scrollY : this.el.scrollTop;
    const maxScroll = scrollH - clientH;

    // 没得滚（内容没超出、或被 display:none 藏起来）就整条撤掉
    if (maxScroll <= 2 || clientH <= 0 || g.height <= 0) {
      this._hide();
      return;
    }

    const h = Math.max(MIN_THUMB, Math.round((g.height * clientH) / scrollH));
    const travel = g.height - h;
    const y = Math.round((maxScroll ? scrollTop / maxScroll : 0) * travel);

    this.box.style.top = `${g.top}px`;
    this.box.style.height = `${g.height}px`;
    this.box.style.left = `${g.right - 10}px`;
    this.bar.style.top = `${y}px`;
    this.bar.style.height = `${h}px`;

    if (show) {
      this.box.classList.add('is-on');
      this.visible = true;
      this._idle();
    }
  }

  _hide() {
    this.box.classList.remove('is-on');
    this.visible = false;
    clearTimeout(this.timer);
  }

  _idle() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.dragging) this._hide();
    }, IDLE_MS);
  }

  /** 滑块可以拖：藏起原生滚动条之后，鼠标拖动这个入口不能丢 */
  _bindDrag() {
    this.bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.visible) return;
      e.preventDefault();
      const g = this._geom();
      const h = this.bar.offsetHeight;
      const travel = g.height - h;
      const clientH = this.isWindow ? window.innerHeight : this.el.clientHeight;
      const maxScroll = this.el.scrollHeight - clientH;
      if (travel <= 0 || maxScroll <= 0) return;

      this.dragging = true;
      this.box.classList.add('is-on', 'is-drag');
      clearTimeout(this.timer);
      const startY = e.clientY;
      const startTop = this.isWindow ? window.scrollY : this.el.scrollTop;
      const prevSelect = document.documentElement.style.userSelect;
      document.documentElement.style.userSelect = 'none';

      const onMove = (ev) => {
        const next = startTop + ((ev.clientY - startY) / travel) * maxScroll;
        if (this.isWindow) window.scrollTo({ top: next });
        else this.el.scrollTop = next;
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        document.documentElement.style.userSelect = prevSelect;
        this.dragging = false;
        this.box.classList.remove('is-drag');
        this._idle();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp, { once: true });
      window.addEventListener('pointercancel', onUp, { once: true });
    });
  }
}

/**
 * 给整页和一组滚动容器装上滚动提示条。
 * 顺带在 <html> 上挂 has-scroll-hint，CSS 据此隐藏原生滚动条；
 * 脚本没跑起来时这个类不存在，原生细滚动条照旧工作。
 *
 * @param {string[]} selectors 需要提示条的 overflow 容器
 * @returns {ScrollHint[]}
 */
export function installScrollHints(selectors = []) {
  const hints = [new ScrollHint(window)];
  for (const sel of selectors) {
    // 现在没得滚的容器（比如还没打开的弹窗）也一并装上：
    // 内容变长之后再滚，提示条自然就出来了，不用再补挂
    document.querySelectorAll(sel).forEach((el) => hints.push(new ScrollHint(el)));
  }
  document.documentElement.classList.add('has-scroll-hint');
  return hints;
}