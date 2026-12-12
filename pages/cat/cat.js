/**
 * 兼容旧入口：复用 components/cat-record 组件，不再维护重复逻辑
 */
Page({
  data: {
    statusBarHeight: 20,
    navbarHeight: 88,
    activeTab: 'weight',
    catTabs: [
      { value: 'weight', label: '体重', icon: 'trend' },
      { value: 'play', label: '陪玩', icon: 'timer' }
    ]
  },

  onLoad(options = {}) {
    const info = getApp().getSystemInfo();
    const statusBarHeight = info.statusBarHeight || 20;
    const tab = options.tab === 'play' ? 'play' : 'weight';
    this.setData({ statusBarHeight, navbarHeight: statusBarHeight + 54, activeTab: tab });
  },

  onShow() {
    const comp = this.selectComponent('#cat-record');
    if (comp && typeof comp.refresh === 'function') comp.refresh(this.data.activeTab);
  },

  onHide() {
    const comp = this.selectComponent('#cat-record');
    if (comp && typeof comp.pause === 'function') comp.pause();
  },

  switchTab(e) {
    const next = e.detail && e.detail.value;
    if (next === 'weight' || next === 'play') {
      this.setData({ activeTab: next });
    }
  }
});
