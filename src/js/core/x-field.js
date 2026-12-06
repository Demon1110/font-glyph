/**
 * 配置化控件：把一个配置项声明成一段数据，页面上自动长成一行控件。
 *
 *   <x-field key="border" label="边栏粗细" type="range" min="0" max="14" unit="%"></x-field>
 *
 * 或者由 renderFields() 从配置对象批量生成：
 *
 *   renderFields([
 *     { key: 'border', label: '边栏粗细', type: 'range', min: 0, max: 14, unit: '%',
 *       disableWhen: ['style', 'bai'] },
 *   ], document.getElementById('cfgFields'), store);
 *
 * 这一层不重复造轮子：控件本身还是原生 input / select / button，值同步直接复用 core/bind.js，
 * 所以「声明式写死的控件」和「配置生成的控件」走的是同一套读写与无障碍逻辑。
 *
 * 不支持 Shadow DOM —— 全站共用一套 CSS，封进影子树会逼着把样式复制一遍。
 */

import { bindAll } from './bind.js';

const OPTION_SPLIT = /\s*[,|]\s*/;

/** "白文:bai,朱文:zhu" → [{ label, value }]，只有名字没有值就用名字当值 */
function parseOptions(raw) {
  if (!raw) return [];
  return raw.split(OPTION_SPLIT).filter(Boolean).map((item) => {
    const i = item.indexOf(':');
    if (i < 0) return { label: item, value: item };
    return { label: item.slice(0, i), value: item.slice(i + 1) };
  });
}

const ATTRS = ['key', 'type', 'label', 'unit', 'min', 'max', 'step', 'options', 'hint',
  'when-key', 'when-value', 'disable-when-key', 'disable-when-value'];

export class XField extends HTMLElement {
  static get observedAttributes() { return ATTRS; }

  constructor() {
    super();
    this._store = null;
    this._off = null;
    this._format = null;   // 读数格式化函数，renderFields 传进来
  }

  set store(v) {
    this._store = v;
    if (this.isConnected) this._mount();
  }

  get store() { return this._store; }

  connectedCallback() {
    this._mount();
  }

  disconnectedCallback() {
    if (this._off) { this._off(); this._off = null; }
    if (this.binding) { this.binding.dispose(); this.binding = null; }
  }

  attributeChangedCallback() {
    if (this._built && this.isConnected) this._mount(true);
  }

  /** 建 DOM 并接到 store 上；rebuild 时先清空重来（属性变了） */
  _mount(rebuild = false) {
    if (!this._store) return;
    if (rebuild && this._built) {
      if (this._off) { this._off(); this._off = null; }
      if (this.binding) { this.binding.dispose(); this.binding = null; }
      this._built = false;
      this.replaceChildren();
    }
    if (!this._built) this._build();
    this._applyRules();
  }

  _build() {
    const a = (n) => this.getAttribute(n);
    const key = a('key');
    if (!key) return;
    const type = a('type') || 'range';
    const label = a('label') || key;
    const id = this.id ? `${this.id}-input` : `xf-${key}`;

    const row = document.createElement('div');
    row.className = 'xf-row';

    const head = document.createElement('div');
    head.className = 'xf-head';
    const lab = document.createElement('label');
    lab.className = 'xf-label';
    lab.htmlFor = id;
    lab.textContent = label;
    head.append(lab);

    let ctl;
    if (type === 'seg') {
      ctl = document.createElement('div');
      ctl.className = 'xf-seg';
      ctl.setAttribute('role', 'group');
      ctl.setAttribute('aria-label', label);
      for (const opt of parseOptions(a('options'))) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = opt.label;
        b.dataset.bind = key;
        b.dataset.bindValue = opt.value;
        ctl.append(b);
      }
    } else if (type === 'select') {
      ctl = document.createElement('select');
      ctl.id = id;
      ctl.dataset.bind = key;
      for (const opt of parseOptions(a('options'))) {
        ctl.append(new Option(opt.label, opt.value));
      }
      head.append(ctl);
    } else if (type === 'switch') {
      ctl = document.createElement('input');
      ctl.type = 'checkbox';
      ctl.id = id;
      ctl.dataset.bind = key;
    } else {
      ctl = document.createElement('input');
      ctl.type = type;
      ctl.id = id;
      ctl.dataset.bind = key;
      for (const n of ['min', 'max', 'step']) {
        if (a(n) != null) ctl.setAttribute(n, a(n));
      }
    }

    // 读数：只有数值类才有必要显示
    if (type === 'range' || type === 'number') {
      const val = document.createElement('span');
      val.className = 'xf-val';
      val.dataset.bindLabel = key;
      if (a('unit')) val.dataset.bindUnit = a('unit');
      head.append(val);
    }

    row.append(head);
    if (type === 'seg' || type === 'select' || type === 'switch') {
      // 分段按钮 / 下拉 / 开关放在标题右边，跟页面里其他控件保持同一行语义
      if (type !== 'select') row.append(ctl);
    } else {
      row.append(ctl);
    }

    if (a('hint')) {
      const hint = document.createElement('div');
      hint.className = 'xf-hint';
      hint.textContent = a('hint');
      row.append(hint);
    }

    this.append(row);
    this.binding = bindAll(this, this._store, {
      activeClass: 'is-active',
      // 读数格式跟着字段走：同样是「3」，倾斜要写 3.0°，字距要写 +3.0%
      format: this._format ? { [key]: this._format } : undefined
    });
    this._built = true;
  }

  /** 显隐 / 禁用：只认「某个键等于某个值」，不搞字符串表达式 */
  _applyRules() {
    const key = this.getAttribute('when-key');
    const want = this.getAttribute('when-value');
    const dKey = this.getAttribute('disable-when-key');
    const dWant = this.getAttribute('disable-when-value');
    if (!key && !dKey) return;
    const apply = () => {
      if (key) this.hidden = String(this._store.get(key)) !== String(want);
      if (dKey) {
        const off = String(this._store.get(dKey)) === String(dWant);
        const input = this.querySelector('input,select,button');
        if (input) {
          input.disabled = off;
          this.classList.toggle('is-disabled', off);
        }
      }
    };
    apply();
    this._off = this._store.subscribe(apply);
  }
}

let defined = false;

export function defineField() {
  if (defined || customElements.get('x-field')) { defined = true; return; }
  customElements.define('x-field', XField);
  defined = true;
}

/**
 * 按配置对象批量生成控件。
 * @param {Array<object>} schema 每项字段：key / type / label / min / max / step / unit /
 *        options（"文案:值,文案:值"）/ hint / when / disableWhen（[键, 值]）
 * @param {HTMLElement} mount 挂载点
 * @param {object} store createStore 的实例
 */
export function renderFields(schema, mount, store) {
  defineField();
  const frag = document.createDocumentFragment();
  for (const item of schema) {
    const el = document.createElement('x-field');
    el.setAttribute('key', item.key);
    if (item.type) el.setAttribute('type', item.type);
    if (item.label) el.setAttribute('label', item.label);
    for (const n of ['min', 'max', 'step']) {
      if (item[n] != null) el.setAttribute(n, String(item[n]));
    }
    if (item.unit) el.setAttribute('unit', item.unit);
    if (item.options) {
      el.setAttribute('options', Array.isArray(item.options)
        ? item.options.map((o) => `${o.label}:${o.value}`).join(',')
        : item.options);
    }
    if (item.hint) el.setAttribute('hint', item.hint);
    if (item.when) {
      el.setAttribute('when-key', item.when[0]);
      el.setAttribute('when-value', item.when[1]);
    }
    if (item.disableWhen) {
      el.setAttribute('disable-when-key', item.disableWhen[0]);
      el.setAttribute('disable-when-value', item.disableWhen[1]);
    }
    if (typeof item.format === 'function') el._format = item.format;
    frag.append(el);
  }
  mount.replaceChildren(frag);
  // 连接 store 要等元素进文档之后，元素才有 isConnected
  for (const el of mount.querySelectorAll('x-field')) el.store = store;
  return () => {
    for (const el of mount.querySelectorAll('x-field')) el.store = null;
  };
}