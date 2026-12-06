/**
 * 取字框
 *
 * 截图查字和字体侦探都吃「一个字的图」，但人手里的图片很少只有一个字：
 * 招牌、书页、海报，字挨着字。框选不收紧，32×32 的格子里就会混进邻字，
 * 墨迹外接框也偏，分数再准也没意义。
 *
 * 所以这里统一成一个**正方形**取字框：
 *   - 方框本身可以拖动、可以拖角改大小，正方形保证缩放不变形；
 *   - 框里按 N×N 打参考格（默认 3×3 九宫格），一眼能看出字有没有铺满、有没有压线；
 *   - 框外压暗，只有框里是正常亮度。
 *
 * 方框坐标直接用画布像素，和图上像素一一对应，取格时把这块原样裁出来就行。
 */

const MIN_SIDE = 16;      // 框最小边长（画布像素）
const HANDLE_HIT = 20;    // 拖角的判定半径（CSS 像素）

/**
 * @param {object} opts
 * @param {HTMLCanvasElement} opts.overlay 覆盖层画布，尺寸必须和图片画布一致
 * @param {number} [opts.divide] 分格数，默认 3（九宫格）
 * @param {string} [opts.color] 框线颜色
 * @param {(rect:{x:number,y:number,w:number,h:number})=>void} [opts.onChange] 框变化后的回调
 */
export function createCropBox(opts) {
  const overlay = opts.overlay;
  const ctx = overlay.getContext('2d');
  const color = opts.color || '#0f766e';

  const state = {
    w: 0,
    h: 0,
    divide: Math.min(8, Math.max(1, opts.divide || 3)),
    rect: null,
    drag: null
  };

  const emit = () => {
    if (opts.onChange && state.rect) opts.onChange({ ...state.rect });
  };

  /** 把框夹回图内，并且强制正方形 */
  function clamp(r) {
    if (!state.w || !state.h) return null;
    const max = Math.min(state.w, state.h);
    const side = Math.min(Math.max(MIN_SIDE, Math.round(r.w)), max);
    const x = Math.min(Math.max(0, Math.round(r.x)), state.w - side);
    const y = Math.min(Math.max(0, Math.round(r.y)), state.h - side);
    return { x, y, w: side, h: side };
  }

  /** 默认框：居中、边长占短边 80% */
  function defaultRect() {
    const max = Math.min(state.w, state.h);
    const side = Math.max(MIN_SIDE, Math.round(max * 0.8));
    return clamp({ x: (state.w - side) / 2, y: (state.h - side) / 2, w: side });
  }

  /* ---------- 绘制 ---------- */

  function draw() {
    if (!state.w || !state.h) return;
    ctx.clearRect(0, 0, state.w, state.h);
    const r = state.rect;
    if (!r) return;

    // 框外压暗，框里留白（clearRect 露出下面的图片）
    ctx.fillStyle = 'rgba(15, 18, 25, 0.52)';
    ctx.fillRect(0, 0, state.w, state.h);
    ctx.clearRect(r.x, r.y, r.w, r.h);

    // 画布像素 / CSS 像素：线条和拖角按屏幕上的大小来，不随图分辨率变粗变细
    const cssW = overlay.getBoundingClientRect().width || state.w;
    const k = state.w / cssW;
    const lw = Math.max(1, Math.round(1.6 * k));
    const half = lw / 2;

    // 框里的 N×N 参考格：先描一圈白、再压一圈深色，白底黑底都看得见
    if (state.divide > 1) {
      const path = new Path2D();
      for (let i = 1; i < state.divide; i++) {
        const gx = Math.round(r.x + (r.w * i) / state.divide) + 0.5;
        const gy = Math.round(r.y + (r.h * i) / state.divide) + 0.5;
        path.moveTo(gx, r.y);
        path.lineTo(gx, r.y + r.h);
        path.moveTo(r.x, gy);
        path.lineTo(r.x + r.w, gy);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.62)';
      ctx.lineWidth = Math.max(1.5, lw * 1.4);
      ctx.stroke(path);
      ctx.strokeStyle = 'rgba(20, 24, 33, 0.45)';
      ctx.lineWidth = Math.max(1, lw * 0.8);
      ctx.stroke(path);
    }

    // 框线：先描一圈深色，再压一层亮色，深浅底图都看得清
    ctx.strokeStyle = 'rgba(8, 12, 20, 0.55)';
    ctx.lineWidth = lw + Math.max(2, Math.round(2 * k));
    ctx.strokeRect(r.x - half, r.y - half, r.w + lw, r.h + lw);
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.strokeRect(r.x - half, r.y - half, r.w + lw, r.h + lw);

    // 四个拖角：同样先深后白，浅底图上也不会看不见
    const arm = Math.min(Math.max(14 * k, r.w * 0.18), r.w * 0.34);
    const corners = [
      [r.x, r.y, 1, 1],
      [r.x + r.w, r.y, -1, 1],
      [r.x, r.y + r.h, 1, -1],
      [r.x + r.w, r.y + r.h, -1, -1]
    ];
    const grip = new Path2D();
    for (const [cx, cy, sx, sy] of corners) {
      grip.moveTo(cx + sx * arm, cy);
      grip.lineTo(cx, cy);
      grip.lineTo(cx, cy + sy * arm);
    }
    ctx.lineCap = 'square';
    ctx.strokeStyle = 'rgba(8, 12, 20, 0.55)';
    ctx.lineWidth = Math.max(4, Math.round(5 * k));
    ctx.stroke(grip);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(2, Math.round(2.5 * k));
    ctx.stroke(grip);
  }

  /* ---------- 命中判定 ---------- */

  function pointOf(e) {
    const box = overlay.getBoundingClientRect();
    const k = state.w / (box.width || state.w);
    return {
      x: (e.clientX - box.left) * k,
      y: (e.clientY - box.top) * k,
      k
    };
  }

  function cornerAt(p) {
    const r = state.rect;
    if (!r) return '';
    const hit = HANDLE_HIT * p.k;
    const nearL = Math.abs(p.x - r.x) <= hit;
    const nearR = Math.abs(p.x - (r.x + r.w)) <= hit;
    const nearT = Math.abs(p.y - r.y) <= hit;
    const nearB = Math.abs(p.y - (r.y + r.h)) <= hit;
    if (nearL && nearT) return 'nw';
    if (nearR && nearT) return 'ne';
    if (nearL && nearB) return 'sw';
    if (nearR && nearB) return 'se';
    return '';
  }

  function inside(p) {
    const r = state.rect;
    return r && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  }

  /* ---------- 交互 ---------- */

  overlay.addEventListener('pointerdown', (e) => {
    if (!state.rect) return;
    e.preventDefault();
    try { overlay.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有真实指针，忽略 */ }
    const p = pointOf(e);
    const corner = cornerAt(p);
    if (corner) {
      state.drag = { mode: corner, rect0: { ...state.rect } };
      return;
    }
    if (!inside(p)) {
      // 点在框外：把框挪到点的位置，省得先拖再挪
      state.rect = clamp({
        x: p.x - state.rect.w / 2,
        y: p.y - state.rect.h / 2,
        w: state.rect.w
      });
      draw();
      emit();
    }
    state.drag = { mode: 'move', start: p, rect0: { ...state.rect } };
  });

  overlay.addEventListener('pointermove', (e) => {
    if (!state.drag) {
      if (!state.rect) return;
      const corner = cornerAt(pointOf(e));
      overlay.style.cursor = corner ? `${corner}-resize` : inside(pointOf(e)) ? 'move' : 'crosshair';
      return;
    }
    const p = pointOf(e);
    const d = state.drag;
    if (d.mode === 'move') {
      state.rect = clamp({
        x: d.rect0.x + (p.x - d.start.x),
        y: d.rect0.y + (p.y - d.start.y),
        w: d.rect0.w
      });
    } else {
      // 拖角：对角的角是锚点，边长取横竖位移里大的那个，手感跟手
      const r0 = d.rect0;
      const anchorX = d.mode.includes('w') ? r0.x + r0.w : r0.x;
      const anchorY = d.mode.includes('n') ? r0.y + r0.h : r0.y;
      const side = Math.max(MIN_SIDE, Math.abs(p.x - anchorX), Math.abs(p.y - anchorY));
      const x = d.mode.includes('w') ? anchorX - side : anchorX;
      const y = d.mode.includes('n') ? anchorY - side : anchorY;
      state.rect = clamp({ x, y, w: side });
    }
    draw();
    emit();
  });

  const endDrag = () => {
    if (!state.drag) return;
    state.drag = null;
    draw();
    emit();
  };
  overlay.addEventListener('pointerup', endDrag);
  overlay.addEventListener('pointercancel', endDrag);

  return {
    /** 换图片时调用：设画布尺寸并给一个默认框 */
    setSize(w, h, rect) {
      state.w = Math.max(1, Math.round(w));
      state.h = Math.max(1, Math.round(h));
      overlay.width = state.w;
      overlay.height = state.h;
      state.rect = clamp(rect || defaultRect());
      draw();
      return { ...state.rect };
    },
    get rect() {
      return state.rect ? { ...state.rect } : null;
    },
    set rect(r) {
      state.rect = clamp(r);
      draw();
    },
    /** 整张图取用（正方形，取短边的中间一块） */
    reset() {
      state.rect = defaultRect();
      draw();
      emit();
      return { ...state.rect };
    },
    get divide() {
      return state.divide;
    },
    setDivide(n) {
      state.divide = Math.min(8, Math.max(1, Math.round(n) || 1));
      draw();
    },
    redraw: draw
  };
}