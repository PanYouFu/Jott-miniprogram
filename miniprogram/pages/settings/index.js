/**
 * Jott — 「我的」页（F7 1A）
 *
 * 按 Figma 实现整页 UI；只有「提醒设置」有真实逻辑，
 * 其余行只做视觉/toast。资料卡用占位头像 + 真实任务统计。
 */
const {
  TEMPLATE_ID,
  defaultSettings,
  normalizeSettings,
  formatTimesSummary,
  formatProfileDays,
  cacheSettings,
  readCachedSettings,
} = require('../../utils/reminder');

Page({
  data: {
    statusBarHeight: 0,
    navHeight: 44,
    navRightInset: 0,
    loading: true,
    settings: defaultSettings(),
    timesSummary: '',
    profile: { name: 'Jott 用户', line: '刚刚开始', initial: 'J' },
    sheetVisible: false,
    saving: false,
    showTest: true,
  },

  onLoad() {
    const sys = wx.getSystemInfoSync();
    let navRightInset = 0;
    let navHeight = 44;

    try {
      const menu = wx.getMenuButtonBoundingClientRect();
      navRightInset = Math.max(0, sys.windowWidth - menu.left + 8);
      navHeight = Math.max(44, menu.height + (menu.top - sys.statusBarHeight) * 2);
    } catch (err) {
      // 取不到胶囊时用默认值
    }

    this.setData({
      statusBarHeight: sys.statusBarHeight || 0,
      navRightInset,
      navHeight,
    });

    const cached = readCachedSettings();
    if (cached) this._applySettings(cached, false);

    try {
      const account = wx.getAccountInfoSync();
      const env = account && account.miniProgram && account.miniProgram.envVersion;
      this.setData({ showTest: env !== 'release' });
    } catch (err) {
      this.setData({ showTest: true });
    }
  },

  onShow() {
    this.loadSettings();
    this.loadProfile();
  },

  _applySettings(settings, cache = true) {
    const normalized = normalizeSettings(settings);
    if (cache) cacheSettings(normalized);
    this.setData({
      settings: normalized,
      timesSummary: formatTimesSummary(normalized.times),
    });
  },

  loadSettings() {
    wx.cloud.callFunction({
      name: 'remind',
      data: { action: 'getSettings' },
    }).then((res) => {
      const result = res && res.result;
      if (!result || !result.success) {
        if (!this._settingsLoadWarned) {
          this._settingsLoadWarned = true;
          wx.showToast({
            title: (result && result.error) || '设置加载失败',
            icon: 'none',
          });
        }
        return;
      }
      this._applySettings(result);
    }).catch((err) => {
      console.error('[settings] loadSettings 失败', err);
      if (!this._settingsLoadWarned) {
        this._settingsLoadWarned = true;
        wx.showToast({ title: '设置加载失败', icon: 'none' });
      }
    }).then(() => {
      this.setData({ loading: false });
    });
  },

  loadProfile() {
    wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'getProfileStats' },
    }).then((res) => {
      const result = res && res.result;
      if (!result || !result.success) return;
      const formatted = formatProfileDays(result.totalCount, result.firstCreatedAt);
      this.setData({
        profile: {
          name: 'Jott 用户',
          line: formatted.line,
          initial: 'J',
        },
      });
    }).catch((err) => {
      console.error('[settings] loadProfile 失败', err);
    });
  },

  onBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/home/index' });
    }
  },

  onGear() {
    wx.showToast({ title: '更多设置即将上线', icon: 'none' });
  },

  onComingSoon() {
    wx.showToast({ title: '即将上线', icon: 'none' });
  },

  onLogout() {
    wx.showToast({ title: '小程序无需退出登录', icon: 'none' });
  },

  onOpenReminder() {
    this.setData({ sheetVisible: true });
  },

  onOpenHistory() {
    wx.navigateTo({ url: '/pages/history/index' });
  },

  onSheetClose() {
    if (this.data.saving) return;
    this.setData({ sheetVisible: false });
  },

  /**
   * 弹窗保存。requestSubscribeMessage 必须在这个 tap 的同步链里先调，
   * 不能先 await 云函数，否则会失去手势上下文。
   */
  onSheetSave(e) {
    const detail = e.detail || {};
    const wantEnabled = detail.enabled === true;
    const times = detail.times || [];
    const wasEnabled = this.data.settings.enabled === true;

    if (wantEnabled) {
      if (typeof wx.requestSubscribeMessage !== 'function') {
        wx.showToast({ title: '当前微信版本不支持订阅消息', icon: 'none' });
        return;
      }

      wx.requestSubscribeMessage({
        tmplIds: [TEMPLATE_ID],
        success: (res) => {
          const accepted = !!(res && res[TEMPLATE_ID] === 'accept');
          this._saveSettings({
            enabled: accepted ? true : wasEnabled,
            times,
            accepted,
            wasEnabled,
            wantEnabled: true,
          });
        },
        fail: (err) => {
          // 技术失败不写 enabled / prompted，弹窗保持打开，让用户重试
          console.error('[settings] requestSubscribeMessage 失败', err);
          this.setData({ saving: false });
          wx.showToast({ title: '订阅授权失败，请重试', icon: 'none' });
        },
      });
      return;
    }

    this._saveSettings({
      enabled: false,
      times,
      accepted: false,
      wasEnabled,
      wantEnabled: false,
    });
  },

  _saveSettings({ enabled, times, accepted, wasEnabled, wantEnabled }) {
    this.setData({ saving: true });

    wx.cloud.callFunction({
      name: 'remind',
      data: {
        action: 'saveSettings',
        enabled,
        times,
        // 只有真正接受授权时才把首次引导标记为已提示；
        // 关闭总开关/拒绝授权都不应该永久压掉首页卡片。
        prompted: accepted === true,
      },
    }).then((res) => {
      const result = res && res.result;
      if (!result || !result.success) {
        wx.showToast({
          title: (result && result.error) || '保存失败，请重试',
          icon: 'none',
        });
        return;
      }

      this._applySettings(result.settings || {
        enabled,
        times,
        prompted_at: accepted === true ? new Date().toISOString() : null,
      });
      this.setData({ sheetVisible: false });

      if (!wantEnabled) {
        wx.showToast({
          title: wasEnabled ? '提醒已关闭' : '设置已保存',
          icon: 'none',
        });
      } else if (accepted) {
        wx.showToast({ title: '已保存', icon: 'success' });
      } else if (wasEnabled && enabled) {
        wx.showToast({ title: '设置已保存，未补充提醒次数', icon: 'none' });
      } else {
        wx.showToast({ title: '未开启提醒，可稍后再试', icon: 'none' });
      }
    }).catch((err) => {
      console.error('[settings] saveSettings 失败', err);
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
    }).then(() => {
      this.setData({ saving: false });
    });
  },

  onSheetTest() {
    wx.cloud.callFunction({
      name: 'remind',
      data: { action: 'sendTest' },
    }).then((res) => {
      const result = res && res.result;
      if (result && result.success) {
        wx.showToast({ title: '测试提醒已发送', icon: 'success' });
      } else {
        wx.showToast({
          title: (result && (result.error || result.error_msg)) || '发送失败',
          icon: 'none',
        });
      }
    }).catch(() => {
      wx.showToast({ title: '发送失败', icon: 'none' });
    });
  },
});
