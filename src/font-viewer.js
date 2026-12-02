/**
 * TTF 字形查看器核心类
 * 基于 opentype.js 解析字体文件，本地渲染，不上传服务器
 */
class FontViewer {
  constructor(options) {
    this.inputEl = document.getElementById(options.inputId);
    this.infoEl = document.getElementById(options.infoId);
    this.gridEl = document.getElementById(options.gridId);
    this.font = null;
    this._bindEvents();
  }

  _bindEvents() {
    this.inputEl.addEventListener('change', (e) => this._handleFile(e));
  }

  async _handleFile(e) {
    const file = e.target.files[0];
    if (!file) return;

    const arrayBuffer = await file.arrayBuffer();
    try {
      this.font = opentype.parse(arrayBuffer);
      this._renderInfo(file.name);
      this._renderGlyphs();
    } catch (err) {
      this.infoEl.innerHTML = `<span style="color:#dc2626">解析失败：${err.message}</span>`;
    }
  }

  _renderInfo(fileName) {
    const { names, unitsPerEm, glyphs } = this.font;
    const cmap = this.font.getBestCmap();
    const charCount = Object.keys(cmap).length;

    this.infoEl.innerHTML = `
      <div>文件：${fileName}</div>
      <div>字体名称：${names.fullName?.en || '-'}</div>
      <div>字号单位：${unitsPerEm} units/em</div>
      <div>总字形数：${glyphs.length} | 有效字符数：${charCount}</div>
    `;
  }

  _renderGlyphs() {
    this.gridEl.innerHTML = '';
    const cmap = this.font.getBestCmap();
    const codePoints = Object.keys(cmap).map(Number);

    // 分批渲染，避免大字体卡顿
    const batchSize = 200;
    let index = 0;

    const renderBatch = () => {
      const batch = codePoints.slice(index, index + batchSize);
      const fragment = document.createDocumentFragment();

      for (const cp of batch) {
        const item = this._createGlyphItem(cp);
        fragment.appendChild(item);
      }
      this.gridEl.appendChild(fragment);

      index += batchSize;
      if (index < codePoints.length) {
        requestAnimationFrame(renderBatch);
      }
    };

    renderBatch();
  }

  _createGlyphItem(codePoint) {
    const char = String.fromCodePoint(codePoint);
    const glyph = this.font.charToGlyph(char);

    const wrap = document.createElement('div');
    wrap.className = 'glyph-item';

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');

    // 绘制字形：基线对齐，垂直居中
    const fontSize = 40;
    const y = canvas.height - 12; // 基线位置
    const path = glyph.getPath(4, y, fontSize);
    path.fill = '#111827';
    path.draw(ctx);

    const label = document.createElement('div');
    label.className = 'glyph-char';
    label.textContent = char;

    const code = document.createElement('div');
    code.textContent = `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;

    wrap.appendChild(canvas);
    wrap.appendChild(label);
    wrap.appendChild(code);
    return wrap;
  }

  /**
   * 校验单个字符是否被字体支持
   * @param {string} char 单个字符
   * @returns {boolean}
   */
  hasChar(char) {
    if (!this.font) return false;
    const cmap = this.font.getBestCmap();
    return char.codePointAt(0) in cmap;
  }
}

// 暴露到全局，方便页面调用
window.FontViewer = FontViewer;
