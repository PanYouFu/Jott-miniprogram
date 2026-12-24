/**
 * Jott · 记一下 — jott-icon 组件
 *
 * 图标数据：icons-data.js（独立维护）
 * 渲染方式：CSS background-image + URL编码 SVG（微信小程序兼容方案）
 */
const { TEMPLATES, FALLBACK } = require('./icons-data');
const { resolveIconColor, subscribeTheme } = require('../../utils/theme');

Component({
  properties: {
    name:  { type: String, value: '' },
    size:  { type: Number, value: 24 },
    color: { type: String, value: 'text' },
  },

  data: { bgImage: '' },

  lifetimes: {
    attached() {
      this.updateIcon();
      this._unsubscribeTheme = subscribeTheme(() => this.updateIcon());
    },
    detached() {
      if (this._unsubscribeTheme) this._unsubscribeTheme();
    },
  },

  observers: {
    'name, color'() { this.updateIcon(); },
  },

  methods: {
    updateIcon() {
      const { name } = this.properties;
      const color = resolveIconColor(this.properties.color);
      let svg = TEMPLATES[name];
      if (!svg) svg = FALLBACK;

      svg = svg.replace(/\{color\}/g, color);

      const encoded = svg
        .replace(/#/g, '%23')
        .replace(/"/g, '\'');

      this.setData({ bgImage: 'url("data:image/svg+xml,' + encoded + '")' });
    },
  },
});
