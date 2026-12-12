/**
 * 兼容旧入口：复用 components/health-record 组件，不再维护重复逻辑
 */
Page({
  data: {
    statusBarHeight: 20,
    navbarHeight: 88,
    activeTab: 'period',
    healthTabs: [
      { value: 'period', label: '经期', icon: 'flower' },
      { value: 'checkup', label: '体检', icon: 'health' }
    ]
  },

  onLoad(options = {}) {
    const info = getApp().getSystemInfo();
    const statusBarHeight = info.statusBarHeight || 20;
    const tab = options.tab === 'checkup' ? 'checkup' : 'period';
    this.setData({ statusBarHeight, navbarHeight: statusBarHeight + 54, activeTab: tab });
  },

  onShow() {
    const comp = this.selectComponent('#health-record');
    if (comp && typeof comp.refresh === 'function') comp.refresh(this.data.activeTab);
  },

  switchTab(e) {
    const next = e.detail && e.detail.value;
    if (next === 'period' || next === 'checkup') {
      this.setData({ activeTab: next });
    }
  }
});
