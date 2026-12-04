/**
 * 查看器：选择、字帖与分享图
 * 框选或点选一组字，转跳到字帖页，或生成一张分享图。
 *
 * 方法里一律通过 this 访问实例状态；装到 FontViewer.prototype 上之后和核心类没有区别。
 */

import { mergeMethods } from './mixin.js';

export function installShare(FontViewer) {
  class ShareMethods {
  _selectCp(cp, scroll) {
    const idx = this._list.findIndex((en) => this._cpOfEntry(en) === cp);
    if (idx < 0) return false;
    if (scroll === false) {
      this.selIdx = idx;
      this.selCp = cp;
      this._paintSel();
      return true;
    }
    this._selectIndex(idx);
    return true;
  }

  /* ================= 字帖 ================= */

  /**
   * 字帖的排版、配置与打印已拆到独立页面 copybook.html。
   * 这里只负责把「要练哪些字」和「当前是哪款内置字体」带过去；
   * 本机字体与拖进来的临时文件没有可分享的地址，过去后需在那边重选。
   */
  _openWorksheet(cps) {
    if (!this.font) return;
    let list = (cps || []).filter((cp) => this.cpToGid.has(cp));
    if (!list.length && this.currentDetailCp !== null) list = [this.currentDetailCp];
    if (!list.length) {
      this.toast('先勾几个字，或打开一个字再点「单字字帖」', true);
      return;
    }
    list = list.slice(0, 200);

    const q = new URLSearchParams({ chars: list.map((cp) => String.fromCodePoint(cp)).join('') });
    if (this.activeFontPath) q.set('font', this.activeFontPath);
    const w = window.open(`./copybook.html?${q.toString()}`, '_blank');
    if (!w) this.toast('浏览器拦截了新窗口，请允许弹窗后再试', true);
  }

  /** 把当前字排成一张 1080×1350 的方形分享图 */
  _shareCard() {
    const cp = this.currentDetailCp;
    if (cp === null || cp === undefined) return;
    const gid = this.cpToGid.get(cp);
    if (gid === undefined) return;

    const W = 1080;
    const H = 1350;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');

    // 纸底 + 细框
    ctx.fillStyle = '#fbfaf6';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#e4ddcf';
    ctx.lineWidth = 2;
    ctx.strokeRect(46, 46, W - 92, H - 92);

    const d = this._lastDictEntry || {};
    const ch = String.fromCodePoint(cp);
    const family = this.fontNameEl.textContent || '';

    ctx.fillStyle = '#9a9384';
    ctx.font = '500 22px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('字体字形查看器', 92, 118);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#b8b1a1';
    ctx.fillText(`U+${this._hex(cp)}`, W - 92, 118);

    // 淡田字格，衬在字形下面
    const gx = 190, gy = 220, gs = 700;
    ctx.strokeStyle = 'rgba(180, 170, 150, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([7, 7]);
    ctx.beginPath();
    ctx.moveTo(gx + gs / 2, gy); ctx.lineTo(gx + gs / 2, gy + gs);
    ctx.moveTo(gx, gy + gs / 2); ctx.lineTo(gx + gs, gy + gs / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 字形
    const upm = this.font.unitsPerEm || 1000;
    const size = 640;
    const scale = size / upm;
    const glyph = this.font.glyphs.get(gid);
    const adv = (glyph.advanceWidth || upm) * scale;
    const x = (W - adv) / 2;
    const y = gy + (gs + size * 0.76) / 2;
    ctx.fillStyle = '#1b1f27';
    try {
      const p = glyph.getPath(x, y, size);
      p.fill = '#1b1f27';
      p.draw(ctx);
    } catch (e) { /* ignore */ }

    // 字 / 读音
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1b1f27';
    ctx.font = '600 46px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    const read = [d.p, d.r ? `部首 ${d.r}` : '', d.s ? `${d.s} 画` : ''].filter(Boolean).join('　');
    ctx.fillText(ch, W / 2, 1052);
    ctx.font = '500 34px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#6c6659';
    if (read) ctx.fillText(read, W / 2, 1104);

    ctx.font = '400 26px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#8b8474';
    ctx.fillText(family, W / 2, 1180);

    ctx.strokeStyle = '#e4ddcf';
    ctx.beginPath();
    ctx.moveTo(300, 1222);
    ctx.lineTo(W - 300, 1222);
    ctx.stroke();

    ctx.font = '400 20px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.fillStyle = '#b0a999';
    ctx.fillText('github.cary.fun', W / 2, 1268);

    cv.toBlob((blob) => {
      if (!blob) { this.toast('分享图生成失败', true); return; }
      this._download(blob, `分享图-${ch}-${this._safeName(family)}.png`);
      this.toast('分享图已保存');
    }, 'image/png');
  }

  _download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  _safeName(s) {
    return String(s || '字体').replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 40);
  }
  }

  mergeMethods(ShareMethods, FontViewer);
}
