/**
 * 字帖：导出 PNG
 * 用 canvas 把字帖重画一遍（范字与描红直接走字体轮廓，不截屏），200dpi，
 * 多页竖着拼成一张长图，方便发微信或交给打印店。
 */

import { mergeMethods } from '../viewer/mixin.js';

/** canvas 里画字帖用的字体栈：正文与缺字兜底 */
const PNG_FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const PNG_KAI = '"KaiTi", "STKaiti", "Kaiti SC", "SimSun", "Songti SC", "Noto Serif CJK SC", serif';
export const GRID_NAME = {
  tian: '田字格', mi: '米字格', fang: '方格', hui: '回宫格',
  line: '横线本', four: '四线三格', num: '数字格'
};

export function installPngExport(CopybookMaker) {
  class PngMethods {
  /** 导出一张 PNG：单页就是一页，多页竖着拼成一张长图，方便发微信或交给打印店 */
  async exportPng() {
    if (!this._lastHtml) { this.toast('还没有可导出的字帖', true); return; }
    // 竖排与联版的版式跟网格不是一套画法，交给打印 / HTML 下载更稳妥
    if (this.s.dir === 'v' || this.s.impose > 1) {
      this.toast('竖排、联版暂时只能打印或下载 HTML，图片导出只支持横排单联', true);
      return;
    }
    const L = this._layout();
    const pages = L.pages;
    if (!pages.length) { this.toast('还没有可导出的内容', true); return; }

    const gapMm = pages.length > 1 ? 6 : 0;
    const totalMm = pages.length * L.H + (pages.length - 1) * gapMm;
    await this._hydrateDict();                 // 标注数据可能还在路上，等它到齐再画
    let dpi = 200;                            // 200 dpi 打出来已经够清楚
    while ((totalMm / 25.4) * dpi > 14000 && dpi > 100) dpi -= 20;
    const k = dpi / 25.4;                      // 每毫米多少像素

    const cv = document.createElement('canvas');
    cv.width = Math.round(L.W * k);
    cv.height = Math.round(totalMm * k);
    const ctx = cv.getContext('2d');
    if (!ctx) { this.toast('这个浏览器画不了图，换个浏览器试试', true); return; }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);

    const dateStr = (() => {
      const t = new Date();
      return `${t.getFullYear()} 年 ${t.getMonth() + 1} 月 ${t.getDate()} 日`;
    })();

    pages.forEach((rows, pi) => {
      const oy = pi * (L.H + gapMm) * k;
      ctx.save();
      ctx.translate(0, oy);
      this._pngPage(ctx, L, rows, pi, pages.length, k, dateStr);
      ctx.restore();
      // 页与页之间给一道淡分隔，长图里能看出这是一页翻一页
      if (pages.length > 1) {
        ctx.fillStyle = '#e6e9f0';
        ctx.fillRect(0, oy + L.H * k, cv.width, gapMm * k);
      }
    });

    const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
    if (!blob) { this.toast('导出失败，换 Chrome / Edge 再试', true); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.s.title || '字帖'}-${this._safeName(this.fontLabel)}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    this.toast(pages.length > 1 ? `已导出 PNG，共 ${pages.length} 页拼成一张长图` : '已导出 PNG 图片');
  }

  /** 在 canvas 上重画一页：布局参数和网页版是同一份，所以位置不会漂 */
  _pngPage(ctx, L, rows, pi, total, k, dateStr) {
    const s = this.s;
    const px = (v) => v * k;
    let y = px(L.m);

    if (s.title || s.nameLine) {
      if (s.title) {
        ctx.fillStyle = '#1b1f27';
        ctx.font = `600 ${px(5.4)}px ${PNG_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.title, px(L.W / 2), y + px(5));
        y += px(10);
      }
      if (s.nameLine) {
        ctx.font = `${px(3.4)}px ${PNG_FONT}`;
        ctx.fillStyle = '#616a78';
        ctx.textBaseline = 'middle';
        const pad = px(6);
        const slot = (px(L.W) - pad * 2) / 3;
        ['姓名：', '日期：', '用时：'].forEach((t, i) => {
          const x = pad + slot * i;
          ctx.textAlign = 'left';
          ctx.fillText(t, x, y + px(4.4));
          const w = ctx.measureText(t).width;
          const lineW = Math.max(px(10), Math.min(px(28), slot - w - px(8)));
          ctx.strokeStyle = '#98a1b0';
          ctx.lineWidth = px(0.3);
          ctx.beginPath();
          ctx.moveTo(x + w + px(1.5), y + px(6.4));
          ctx.lineTo(x + w + px(1.5) + lineW, y + px(6.4));
          ctx.stroke();
        });
        y += px(7);
      }
      y += px(3);
    }

    const cellW = px(L.cellMm);
    const cellH = px(L.cellH || L.cellMm);
    const gapPx = px(L.gap);
    rows.forEach((row) => {
      if (row.cap) {
        this._pngCaption(ctx, row, px(L.m), y, px(L.capMm), k);
        y += px(L.capMm);
      } else {
        y += px(L.capMm);                     // 无标注的行靠上边距留白，跟网页版一致
      }
      if (row.list) {
        // 词组：整组连着写，格子数就是词长
        row.list.forEach((it, i) => {
          this._pngCell(ctx, it, row.kind, px(L.m) + i * (cellW + gapPx), y, cellW, cellH, k);
        });
      } else {
        const n = row.model + row.trace + row.blank;
        for (let i = 0; i < n; i++) {
          const kind = i < row.model ? 'model' : i < row.model + row.trace ? 'trace' : 'blank';
          this._pngCell(ctx, row, kind, px(L.m) + i * (cellW + gapPx), y, cellW, cellH, k);
        }
      }
      y += cellH + px(L.rowGap);
    });

    if (s.footer || s.pageNo) {
      const fy = px(L.H) - px(6.5);
      ctx.font = `${px(3)}px ${PNG_FONT}`;
      ctx.fillStyle = '#98a1b0';
      ctx.textBaseline = 'middle';
      if (s.footer) {
        ctx.textAlign = 'left';
        ctx.fillText(`${this.fontLabel} · ${dateStr}`, px(L.m), fy);
      }
      if (s.pageNo) {
        ctx.textAlign = 'right';
        ctx.fillText(`第 ${pi + 1} 页 / 共 ${total} 页`, px(L.W - L.m), fy);
      }
    }
  }

  _pngCell(ctx, item, kind, x, y, w, h, k) {
    const s = this.s;
    const meta = (this.GRID_META && this.GRID_META[s.grid]) || { ratio: 1 };
    const VH = 100 * meta.ratio;
    const u = w / 100;                         // 横竖同比例：h / VH 正好也等于 u
    ctx.save();
    ctx.translate(x, y);

    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = s.lineColor;

    if (s.grid === 'line') {
      ctx.lineWidth = 1.2 * u;
      ctx.beginPath();
      ctx.moveTo(0, (VH - 1) * u); ctx.lineTo(100 * u, (VH - 1) * u);
      ctx.stroke();
    } else if (s.grid === 'four') {
      const q = VH / 3;
      ctx.lineWidth = 1 * u;
      ctx.beginPath();
      ctx.moveTo(0, 0.6 * u); ctx.lineTo(100 * u, 0.6 * u);
      ctx.moveTo(0, (VH - 0.6) * u); ctx.lineTo(100 * u, (VH - 0.6) * u);
      ctx.stroke();
      ctx.setLineDash([2.6 * u, 2.2 * u]);
      ctx.lineWidth = 0.7 * u;
      ctx.beginPath();
      ctx.moveTo(0, q * u); ctx.lineTo(100 * u, q * u);
      ctx.moveTo(0, 2 * q * u); ctx.lineTo(100 * u, 2 * q * u);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (s.grid === 'num') {
      ctx.lineWidth = 1 * u;
      ctx.beginPath();
      ctx.moveTo(0, VH * 0.1 * u); ctx.lineTo(100 * u, VH * 0.1 * u);
      ctx.moveTo(0, VH * 0.9 * u); ctx.lineTo(100 * u, VH * 0.9 * u);
      ctx.stroke();
      ctx.setLineDash([2.6 * u, 2.2 * u]);
      ctx.lineWidth = 0.7 * u;
      ctx.beginPath();
      ctx.moveTo(0, VH / 2 * u); ctx.lineTo(100 * u, VH / 2 * u);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.lineWidth = 1.2 * u;
      ctx.strokeRect(0.6 * u, 0.6 * u, 98.8 * u, (VH - 1.2) * u);
      ctx.setLineDash([2.6 * u, 2.2 * u]);
      ctx.lineWidth = 0.7 * u;
      ctx.beginPath();
      if (s.grid === 'tian' || s.grid === 'mi' || s.grid === 'hui') {
        ctx.moveTo(50 * u, 1 * u); ctx.lineTo(50 * u, (VH - 1) * u);
        ctx.moveTo(1 * u, VH / 2 * u); ctx.lineTo(99 * u, VH / 2 * u);
      }
      if (s.grid === 'mi') {
        ctx.moveTo(2.5 * u, 2.5 * u); ctx.lineTo(97.5 * u, (VH - 2.5) * u);
        ctx.moveTo(97.5 * u, 2.5 * u); ctx.lineTo(2.5 * u, (VH - 2.5) * u);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      if (s.grid === 'hui') {
        ctx.lineWidth = 0.9 * u;
        ctx.strokeRect(14 * u, (VH - 72) / 2 * u, 72 * u, 72 * u);
      }
    }

    if (kind !== 'blank' && this.font && item) {
      // 非方格格线把字整体缩进格带里，跟网页版用的是同一个缩放
      const f = meta.ratio === 1 ? 1 : (VH - 6) / 100;
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.scale(f * u, f * u);
      ctx.translate(-50, -50);

      if (item.missing) {
        if (s.missingMode === 'system') {
          ctx.fillStyle = kind === 'model' ? s.modelColor : s.traceColor;
          ctx.globalAlpha = kind === 'model' ? 1 : s.traceAlpha / 100;
          ctx.font = `72px ${PNG_KAI}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(item.ch, 50, 52);
          ctx.globalAlpha = 1;
        } else if (s.missingMode === 'mark') {
          ctx.setLineDash([3, 2.4]);
          ctx.strokeStyle = '#c9ced9';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(20, 20, 60, 60);
          ctx.setLineDash([]);
          ctx.fillStyle = '#b3bacb';
          ctx.font = `9px ${PNG_FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('字体未收录', 50, 51);
        }
      } else if (item.gid !== undefined) {
        const d = this._pathD(item.gid);
        if (d) {
          ctx.fillStyle = kind === 'model' ? s.modelColor : s.traceColor;
          ctx.globalAlpha = kind === 'model' ? 1 : s.traceAlpha / 100;
          ctx.fill(new Path2D(d));
        }
      }
      ctx.restore();
    }
    ctx.restore();
  }

  _pngCaption(ctx, row, x, y, h, k) {
    const s = this.s;
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `600 ${3.8 * k}px ${PNG_FONT}`;
    ctx.fillStyle = '#1b1f27';
    const cy = y + h / 2;
    if (row.word) {                        // 词组行：标注就是整词
      ctx.fillText(row.word, x, cy);
      ctx.restore();
      return;
    }
    const d = this.dict.get(row.cp);
    ctx.fillText(row.ch, x, cy);
    let cx = x + ctx.measureText(row.ch).width + 4 * k;

    if (row.missing && (s.missingMode === 'mark' || s.missingMode === 'system')) {
      ctx.font = `${3 * k}px ${PNG_FONT}`;
      ctx.fillStyle = '#c2410c';
      const tag = s.missingMode === 'mark' ? '字体未收录' : '系统字体';
      ctx.fillText(tag, cx, cy);
      cx += ctx.measureText(tag).width + 4 * k;
    }

    const parts = [];
    if (s.showPinyin && d && d.p) parts.push(d.p);
    if (s.showRadical && d && d.r) parts.push(`部首 ${d.r}`);
    if (s.showStrokes && d && d.s) parts.push(`${d.s} 画`);
    if (parts.length) {
      ctx.font = `${3.3 * k}px ${PNG_FONT}`;
      ctx.fillStyle = '#616a78';
      ctx.fillText(parts.join('　'), cx, cy);
    }
    ctx.restore();
  }
  }

  mergeMethods(PngMethods, CopybookMaker);
}
