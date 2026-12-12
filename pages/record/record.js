/**
 * 统一记录页：猫猫（陪玩 / 体重） | 健康（经期 / 体检）
 */
const VALID_TABS = ['play', 'weight', 'period', 'checkup'];

Page({
  data: {
    statusBarHeight: 20,
    navbarHeight: 88,
    currentTab: 'play',
    recordTabs: [
      { value: 'play', label: '陪玩', icon: 'timer' },
      { value: 'weight', label: '体重', icon: 'trend' },
      { value: 'period', label: '经期', icon: 'flower', dividerBefore: true },
      { value: 'checkup', label: '体检', icon: 'health' }
    ]
  },

  onLoad(options = {}) {
    this.initNavbar();
    const remembered = wx.getStorageSync('record:lastTab');
    const requested = options.tab;
    const initialTab = VALID_TABS.includes(requested)
      ? requested
      : (VALID_TABS.includes(remembered) ? remembered : 'play');

    this.setData({ currentTab: initialTab });
  },

  onShow() {
    const app = getApp();
    const globalData = app && app.globalData ? app.globalData : {};
    const target = globalData.targetRecordTab
      || globalData.targetCatTab
      || globalData.targetHealthTab
      || globalData.targetTab;

    if (app && app.globalData) {
      app.globalData.targetRecordTab = null;
      app.globalData.targetCatTab = null;
      app.globalData.targetHealthTab = null;
      if (VALID_TABS.includes(globalData.targetTab)) {
        app.globalData.targetTab = null;
      }
    }

    if (VALID_TABS.includes(target) && target !== this.data.currentTab) {
      this._pauseCatTimerIfNeeded(this.data.currentTab, target);
      wx.setStorageSync('record:lastTab', target);
      this.setData({ currentTab: target }, () => this._refreshActiveComponent(target));
      return;
    }

    this._refreshActiveComponent(this.data.currentTab);
  },

  onHide() {
    const cat = this.selectComponent('#cat-record');
    if (cat && typeof cat.pause === 'function') {
      cat.pause();
    }
  },

  initNavbar() {
    const systemInfo = getApp().getSystemInfo();
    const statusBarHeight = systemInfo.statusBarHeight || 20;
    this.setData({
      statusBarHeight,
      navbarHeight: statusBarHeight + 44 + 10
    });
  },

  switchTab(e) {
    const nextTab = e.detail && e.detail.value;
    if (!VALID_TABS.includes(nextTab)) return;

    if (nextTab === this.data.currentTab) {
      this._refreshActiveComponent(nextTab);
      return;
    }

    this._pauseCatTimerIfNeeded(this.data.currentTab, nextTab);
    wx.setStorageSync('record:lastTab', nextTab);
    this.setData({ currentTab: nextTab }, () => this._refreshActiveComponent(nextTab));
  },

  _pauseCatTimerIfNeeded(prevTab, nextTab) {
    if ((prevTab === 'play' || prevTab === 'weight') && nextTab !== 'play' && nextTab !== 'weight') {
      const cat = this.selectComponent('#cat-record');
      if (cat && typeof cat.pause === 'function') {
        cat.pause();
      }
    }
  },

  _refreshActiveComponent(tab) {
    if (tab === 'play' || tab === 'weight') {
      const cat = this.selectComponent('#cat-record');
      if (cat && typeof cat.refresh === 'function') {
        cat.refresh(tab);
      }
    } else {
      const health = this.selectComponent('#health-record');
      if (health && typeof health.refresh === 'function') {
        health.refresh(tab);
      }
    }
  }
});
