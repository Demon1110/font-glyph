/**
 * 取字舞台
 *
 * 截图查字和字体侦探都吃「一个字的图」，但人手里的图片很少只有一个字：
 * 招牌、书页、海报，字挨着字。整张图直接取格，格子里就混进邻字，墨迹外接框也偏。
 *
 * 所以这里做成**框固定、图能动**：
 *   - 舞台是一块固定高度的取景窗，中间压一个固定不动的正方形框（框里按 N×N 打参考格）；
 *   - 滚轮在取景窗里缩放图片，按住拖动是平移图片，框本身不动；
 *   - 取格时把框对应的那块**原图**像素裁出来，不是把画面上看到的缩略图再放大。
 *
 * 真实像素始终从原图取，所以放大到方块只有几十像素时，识别用的仍是图的原始分辨率。
 */

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 24;      // 图片相对原始像素的最大放大倍数
const PAD = 10;           // 方框离取景窗边缘的留白（CSS 像素）

/**
 * @param {object} opts
 * @param {HTMLCanvasElement} opts.canvas   图片画布
 * @param {HTMLCanvasElement} opts.overlay  覆盖层画布（压暗框外、画框和参考格）
 * @param {number} [opts.divide] 参考格数量，默认 3
 * @param {string} [opts.color] 框线颜色
 * @param {() => void} [opts.onChange] 视角变化后的回调
 */
export function createCropStage(opts) {
  const { canvas, overlay } = opts;
  const ctx = canvas.getContext('2d');
  const octx = overlay.getContext('2d');
  const color = opts.color || '#0f766e';

  const st = {
    img: null,
    iw: 0,
    ih: 0,
    w: 0,          // 取景窗 CSS 尺寸
    h: 0,
    dpr: 1,
    scale: 1,
    ox: 0,
    oy: 0,
    frame: { x: 0, y: 0, w: 0 },
    divide: Math.min(8, Math.max(1, opts.divide || 3)),
    fitScale: 1
  };

  const emit = () => { if (opts.onChange) opts.onChange(); };

  /* ---------- 尺寸 ---------- */

  function measure() {
    const rect = canvas.getBoundingClientRect();
    st.w = Math.max(1, Math.round(rect.width));
    st.h = Math.max(1, Math.round(rect.height));
    st.dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const cv of [canvas, overlay]) {
      cv.width = Math.round(st.w * st.dpr);
      cv.height = Math.round(st.h * st.dpr);
    }
    // 窄屏时取景窗本来就窄，缩放按钮只能压在框上。给底部让出一条，
    // 框往上挪，按钮落在暗处，不挡取字的四个角。
    const bar = st.w < 520 ? 44 : 0;
    const side = Math.max(60, Math.min(st.w - PAD * 2, st.h - PAD * 2 - bar));
    st.frame = { x: (st.w - side) / 2, y: (st.h - bar - side) / 2, w: side, h: side };
  }

  /** 让框里正好铺满图：取短边对齐方框，再居中 */
  function fit() {
    if (!st.img) return;
    const k = st.frame.w / Math.min(st.iw, st.ih);
    st.fitScale = k;
    st.scale = k;
    centerOn();
  }

  function centerOn(ix = st.iw / 2, iy = st.ih / 2) {
    st.ox = st.frame.x + st.frame.w / 2 - ix * st.scale;
    st.oy = st.frame.y + st.frame.h / 2 - iy * st.scale;
    clamp();
  }

  /** 图比框大时不许拖出框外；比框小时固定居中 */
  function clamp() {
    const cell = st.frame;
    const iw = st.iw * st.scale;
    const ih = st.ih * st.scale;
    if (iw <= cell.w) st.ox = cell.x + (cell.w - iw) / 2;
    else st.ox = Math.min(cell.x, Math.max(cell.x + cell.w - iw, st.ox));
    if (ih <= cell.h) st.oy = cell.y + (cell.h - ih) / 2;
    else st.oy = Math.min(cell.y, Math.max(cell.y + cell.h - ih, st.oy));
  }

  function clampScale(k) {
    const lo = Math.max(MIN_ZOOM * st.fitScale, 0.02);
    const hi = Math.max(st.fitScale, MAX_ZOOM);
    return Math.min(hi, Math.max(lo, k));
  }

  /* ---------- 绘制 ---------- */

  function render() {
    if (!st.w) return;
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    ctx.clearRect(0, 0, st.w, st.h);
    if (st.img) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(st.img, st.ox, st.oy, st.iw * st.scale, st.ih * st.scale);
    }
    drawFrame();
  }

  function drawFrame() {
    const f = st.frame;
    octx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    octx.clearRect(0, 0, st.w, st.h);

    // 框外压暗，框里透出图片
    octx.fillStyle = 'rgba(15, 18, 25, 0.52)';
    octx.fillRect(0, 0, st.w, st.h);
    octx.clearRect(f.x, f.y, f.w, f.h);

    // 参考格：先白后深，白底黑底都看得见
    if (st.divide > 1) {
      const path = new Path2D();
      for (let i = 1; i < st.divide; i++) {
        const gx = Math.round(f.x + (f.w * i) / st.divide) + 0.5;
        const gy = Math.round(f.y + (f.h * i) / st.divide) + 0.5;
        path.moveTo(gx, f.y);
        path.lineTo(gx, f.y + f.h);
        path.moveTo(f.x, gy);
        path.lineTo(f.x + f.w, gy);
      }
      octx.strokeStyle = 'rgba(255, 255, 255, 0.62)';
      octx.lineWidth = 2.4;
      octx.stroke(path);
      octx.strokeStyle = 'rgba(20, 24, 33, 0.45)';
      octx.lineWidth = 1.2;
      octx.stroke(path);
    }

    octx.strokeStyle = 'rgba(8, 12, 20, 0.5)';
    octx.lineWidth = 4;
    octx.strokeRect(f.x, f.y, f.w, f.h);
    octx.strokeStyle = color;
    octx.lineWidth = 2;
    octx.strokeRect(f.x, f.y, f.w, f.h);

    // 四角短角标，提示这里是取字区
    const arm = Math.min(18, f.w * 0.16);
    octx.strokeStyle = '#fff';
    octx.lineWidth = 3;
    octx.lineCap = 'square';
    octx.beginPath();
    for (const [cx, cy, sx, sy] of [
      [f.x, f.y, 1, 1], [f.x + f.w, f.y, -1, 1],
      [f.x, f.y + f.h, 1, -1], [f.x + f.w, f.y + f.h, -1, -1]
    ]) {
      octx.moveTo(cx + sx * arm, cy);
      octx.lineTo(cx, cy);
      octx.lineTo(cx, cy + sy * arm);
    }
    octx.stroke();
  }

  /* ---------- 交互 ---------- */

  function pointOf(e) {
    const r = overlay.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  let pan = null;

  overlay.addEventListener('pointerdown', (e) => {
    if (!st.img) return;
    e.preventDefault();
    try { overlay.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有真实指针，忽略 */ }
    const p = pointOf(e);
    pan = { x: p.x, y: p.y, ox: st.ox, oy: st.oy };
    overlay.style.cursor = 'grabbing';
  });

  overlay.addEventListener('pointermove', (e) => {
    if (!pan) return;
    const p = pointOf(e);
    st.ox = pan.ox + (p.x - pan.x);
    st.oy = pan.oy + (p.y - pan.y);
    clamp();
    render();
  });

  const endPan = () => {
    if (!pan) return;
    pan = null;
    overlay.style.cursor = 'grab';
    emit();
  };
  overlay.addEventListener('pointerup', endPan);
  overlay.addEventListener('pointercancel', endPan);

  // 滚轮缩放：以指针位置为中心，指着哪个字就放大哪个字。
  // 绑在取景窗整体上，指针落在框外留白处也能缩，不用精确对准覆盖层。
  const wheelHost = overlay.parentElement || overlay;
  const onWheel = (e) => {
    if (!st.img) return;
    e.preventDefault();
    const p = pointOf(e);
    const f = Math.exp(-e.deltaY * 0.0016);
    const next = clampScale(st.scale * f);
    const k = next / st.scale;
    st.ox = p.x - (p.x - st.ox) * k;
    st.oy = p.y - (p.y - st.oy) * k;
    st.scale = next;
    clamp();
    render();
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(emit, 160);
  };
  wheelHost.addEventListener('wheel', onWheel, { passive: false });

  let wheelTimer = 0;
  let observer = null;

  /* ---------- 对外 ---------- */

  return {
    /** 换图：记住原图，按短边铺满方框并居中 */
    load(img) {
      st.img = img;
      st.iw = img.width || img.naturalWidth || 1;
      st.ih = img.height || img.naturalHeight || 1;
      measure();
      fit();
      render();
      if (!observer && typeof ResizeObserver === 'function') {
        observer = new ResizeObserver(() => {
          const rect = canvas.getBoundingClientRect();
          if (Math.round(rect.width) === st.w && Math.round(rect.height) === st.h) return;
          const prev = st.scale / (st.fitScale || 1);
          measure();
          st.fitScale = st.frame.w / Math.min(st.iw, st.ih);
          st.scale = clampScale(st.fitScale * prev);
          clamp();
          render();
        });
        observer.observe(canvas);
      }
      return this;
    },

    /** 预置一个取景位置：rect 为原图像素坐标，把它摆到框中间 */
    focus(rect) {
      if (!st.img || !rect) return;
      st.scale = clampScale(st.frame.w / Math.max(1, rect.w));
      centerOn(rect.x + rect.w / 2, rect.y + rect.h / 2);
      render();
      emit();
    },

    reset() {
      fit();
      render();
      emit();
    },

    zoom(factor) {
      if (!st.img) return;
      const next = clampScale(st.scale * factor);
      const k = next / st.scale;
      const cx = st.frame.x + st.frame.w / 2;
      const cy = st.frame.y + st.frame.h / 2;
      st.ox = cx - (cx - st.ox) * k;
      st.oy = cy - (cy - st.oy) * k;
      st.scale = next;
      clamp();
      render();
      emit();
    },

    /** 框里那块对应的原图像素坐标（已夹到图内） */
    get imageRect() {
      if (!st.img) return null;
      const f = st.frame;
      const sx = (f.x - st.ox) / st.scale;
      const sy = (f.y - st.oy) / st.scale;
      const side = f.w / st.scale;
      const x = Math.min(Math.max(0, sx), Math.max(0, st.iw - 1));
      const y = Math.min(Math.max(0, sy), Math.max(0, st.ih - 1));
      return {
        x,
        y,
        w: Math.min(side, st.iw - x),
        h: Math.min(side, st.ih - y)
      };
    },

    get scale() { return st.scale; },
    get divide() { return st.divide; },
    setDivide(n) {
      st.divide = Math.min(8, Math.max(1, Math.round(n) || 1));
      drawFrame();
    },
    redraw: render
  };
}

/**
 * 从原图裁一块出来（按原图像素裁，再等比缩到 maxSide 以内）。
 * 两个页面都要拿这块像素去算 32×32 的墨迹格，所以放这里共用。
 */
export function cropCanvas(source, rect, maxSide = 640) {
  const iw = source.width || source.naturalWidth || 1;
  const ih = source.height || source.naturalHeight || 1;
  const x = Math.max(0, Math.min(iw - 1, rect.x));
  const y = Math.max(0, Math.min(ih - 1, rect.y));
  const sw = Math.max(1, Math.min(iw - x, rect.w));
  const sh = Math.max(1, Math.min(ih - y, rect.h));
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(sw * k));
  cv.height = Math.max(1, Math.round(sh * k));
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(source, x, y, sw, sh, 0, 0, cv.width, cv.height);
  return cv;
}