/**
 * AI 会话中心（底部 C 位 Tab 页）
 * 负责快速发起新对话（可选归属、模型和思考深度）及管理历史会话
 */
const api = require('../../utils/api');
const { modelLabel, getModelSettings } = require('../../utils/chatModels');

const EFFORT_OPTIONS = [
  { value: 'medium', shortLabel: 'Medium', label: '中等推理' },
  { value: 'high', shortLabel: 'High', label: '深度推理' },
  { value: 'xhigh', shortLabel: 'XHigh', label: '极致推理' }
];

const EFFORT_LABELS = {
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh'
};

const OWNER_LABELS = {
  Pig: '🐷 猪猪',
  Donkey: '🫏 毛驴',
  Other: '成员'
};

const STARTER_PROMPTS = [
  { title: '理清一个想法', prompt: '我有一个想法有点乱，帮我一步步拆解并理清优先级：' },
  { title: '周末约会灵感', prompt: '帮我们出 3 个轻松、不累又有氛围感的周末半日约会方案。' },
  { title: '解释复杂概念', prompt: '请用通俗易懂的日常例子，帮我讲清楚一个我不太理解的概念：' },
  { title: '帮我润色文字', prompt: '请帮我把下面这段话润色得更自然得体、重点更清晰：' }
];

function formatRelativeTime(isoStr) {
  if (!isoStr) return '';
  const date = new Date(isoStr);
  const ts = date.getTime();
  if (!Number.isFinite(ts)) return '';

  const now = new Date();
  const diffMs = now.getTime() - ts;
  if (diffMs < 60 * 1000) return '刚刚';
  if (diffMs < 60 * 60 * 1000) return `${Math.floor(diffMs / 60000)}分钟前`;

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetDayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((todayStart - targetDayStart) / 86400000);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');

  if (dayDiff === 0) return `今天 ${hh}:${mm}`;
  if (dayDiff === 1) return `昨天 ${hh}:${mm}`;
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

Page({
  data: {
    statusBarHeight: 20,
    navbarHeight: 88,

    configLoaded: false,
    aiEnabled: true,
    disabledReason: '',

    newIsShared: false,
    modelOptions: [],
    model: '',
    newReasoningEffort: 'high',
    effortOptions: EFFORT_OPTIONS,
    starterPrompts: STARTER_PROMPTS,

    currentScope: 'all',
    scopeTabs: [
      { value: 'all', label: '全部', icon: 'chat' },
      { value: 'mine', label: '我的', icon: 'lock' },
      { value: 'shared', label: '共享', icon: 'users' }
    ],

    loading: false,
    creating: false,
    sessions: [],

    showSessionSheet: false,
    activeSession: null,
    showRenameModal: false,
    renameTitle: '',
    renaming: false
  },

  onLoad() {
    this.initNavbar();
    const savedEffort = wx.getStorageSync('ai:preferredEffort');
    if (savedEffort && EFFORT_LABELS[savedEffort]) {
      this.setData({ newReasoningEffort: savedEffort });
    }
    this.loadConfig();
  },

  onShow() {
    this.fetchSessions();
  },

  onPullDownRefresh() {
    Promise.all([this.loadConfig(), this.fetchSessions()])
      .finally(() => wx.stopPullDownRefresh());
  },

  initNavbar() {
    const systemInfo = getApp().getSystemInfo();
    const statusBarHeight = systemInfo.statusBarHeight || 20;
    this.setData({
      statusBarHeight,
      navbarHeight: statusBarHeight + 44 + 10
    });
  },

  stopPropagation() {},

  loadConfig() {
    if (!this._configRequest) {
      this._configRequest = this._fetchConfig().finally(() => { this._configRequest = null; });
    }
    return this._configRequest;
  },

  async _fetchConfig() {
    try {
      const cfg = await api.getChatConfig();
      this._config = cfg;
      const allowed = Array.isArray(cfg?.reasoningEfforts) && cfg.reasoningEfforts.length
        ? EFFORT_OPTIONS.filter(opt => cfg.reasoningEfforts.includes(opt.value))
        : EFFORT_OPTIONS;
      this.setData({
        ...getModelSettings(cfg, this.data.model),
        configLoaded: true,
        aiEnabled: cfg?.enabled !== false,
        disabledReason: cfg?.disabledReason || '',
        effortOptions: allowed.length ? allowed : EFFORT_OPTIONS
      });
    } catch (err) {
      console.warn('获取 AI 配置失败', err);
    }
    return this._config;
  },

  async fetchSessions() {
    const seq = (this._fetchSeq || 0) + 1;
    this._fetchSeq = seq;
    const requestedScope = this.data.currentScope;
    this.setData({ loading: true });
    try {
      const list = await api.getChatSessions(requestedScope);
      if (seq !== this._fetchSeq) return;
      const formatted = (Array.isArray(list) ? list : []).map(item => ({
        ...item,
        modelLabel: modelLabel(item.defaultModel),
        effortLabel: EFFORT_LABELS[item.defaultReasoningEffort] || 'High',
        ownerLabel: OWNER_LABELS[item.owner] || '成员',
        timeText: formatRelativeTime(item.updatedAt || item.createdAt)
      }));
      this.setData({ sessions: formatted, loading: false });
    } catch (err) {
      if (seq !== this._fetchSeq) return;
      console.error('获取 AI 会话列表失败', err);
      this.setData({ loading: false });
    }
  },

  onSelectShared(e) {
    const shared = e.currentTarget.dataset.shared === 'true';
    this.setData({ newIsShared: shared });
  },

  onSelectModel(e) {
    const model = e.currentTarget.dataset.model;
    if (!this.data.creating && this.data.modelOptions.some(option => option.value === model)) {
      this.setData({ model });
    }
  },

  onSelectEffort(e) {
    const effort = e.currentTarget.dataset.effort;
    if (!EFFORT_LABELS[effort]) return;
    this.setData({ newReasoningEffort: effort });
    wx.setStorageSync('ai:preferredEffort', effort);
  },

  onScopeChange(e) {
    const scope = e.detail && e.detail.value;
    if (!['all', 'mine', 'shared'].includes(scope) || scope === this.data.currentScope) return;
    this.setData({ currentScope: scope }, () => this.fetchSessions());
  },

  async startNewChat() {
    await this._createAndNavigate('');
  },

  async onTapStarter(e) {
    if (this.data.configLoaded && !this.data.aiEnabled) return;
    const prompt = e.currentTarget.dataset.prompt || '';
    await this._createAndNavigate(prompt);
  },

  async _createAndNavigate(initialPrompt) {
    if (this.data.creating || (this.data.configLoaded && !this.data.aiEnabled)) return;
    this.setData({ creating: true });
    try {
      if (this._configRequest) await this._configRequest;
      if (this.data.configLoaded && !this.data.aiEnabled) return;
      const model = this.data.model;
      const request = {
        isShared: this.data.newIsShared,
        reasoningEffort: this.data.newReasoningEffort
      };
      if (model) request.model = model;
      const created = await api.createChatSession(request);
      this._navigateToChat({ ...created, defaultModel: created.defaultModel || model }, initialPrompt);
    } catch (err) {
      console.error('创建会话失败', err);
    } finally {
      this.setData({ creating: false });
    }
  },

  openSession(e) {
    const id = e.currentTarget.dataset.id;
    const session = this.data.sessions.find(s => s.id === id);
    if (!session) return;
    this._navigateToChat(session, '');
  },

  _navigateToChat(session, initialPrompt) {
    const app = getApp();
    app.globalData = app.globalData || {};
    app.globalData.pendingChatSession = session;
    app.globalData.pendingChatPrompt = initialPrompt || '';
    app.globalData.pendingChatConfig = this._configRequest || this._config;
    wx.navigateTo({
      url: `/pages/ai/chat?id=${encodeURIComponent(session.id)}`
    });
  },

  openSessionMenu(e) {
    const id = e.currentTarget.dataset.id;
    const session = this.data.sessions.find(s => s.id === id);
    if (!session) return;
    this.setData({
      activeSession: session,
      showSessionSheet: true
    });
  },

  closeSessionSheet() {
    this.setData({ showSessionSheet: false });
  },

  openRenameModal() {
    const session = this.data.activeSession;
    if (!session) return;
    this.setData({
      showSessionSheet: false,
      showRenameModal: true,
      renameTitle: session.title || ''
    });
  },

  closeRenameModal() {
    this.setData({ showRenameModal: false, renameTitle: '' });
  },

  onRenameInput(e) {
    this.setData({ renameTitle: e.detail.value });
  },

  async submitRename() {
    const session = this.data.activeSession;
    const title = (this.data.renameTitle || '').trim();
    if (!session || !title) {
      wx.showToast({ title: '请输入标题', icon: 'none' });
      return;
    }

    this.setData({ renaming: true });
    try {
      await api.updateChatSession(session.id, { title });
      this.setData({ showRenameModal: false, renameTitle: '', renaming: false });
      wx.showToast({ title: '已重命名', icon: 'success' });
      this.fetchSessions();
    } catch (err) {
      console.error('重命名失败', err);
      this.setData({ renaming: false });
    }
  },

  async toggleActiveSessionShared() {
    const session = this.data.activeSession;
    if (!session || !session.isOwner) return;
    const nextShared = !session.isShared;
    this.setData({ showSessionSheet: false });
    try {
      await api.updateChatSession(session.id, { isShared: nextShared });
      wx.showToast({
        title: nextShared ? '已设为两人共享' : '已改为仅自己可见',
        icon: 'none'
      });
      this.fetchSessions();
    } catch (err) {
      console.error('切换共享状态失败', err);
    }
  },

  confirmDeleteActiveSession() {
    const session = this.data.activeSession;
    if (!session || !session.isOwner) return;
    this.setData({ showSessionSheet: false });
    wx.showModal({
      title: '删除对话',
      content: `确定要删除「${session.title}」吗？删除后将无法恢复。`,
      confirmColor: '#b85c52',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await api.deleteChatSession(session.id, { showLoading: true, loadingText: '删除中...' });
          wx.showToast({ title: '已删除', icon: 'success' });
          this.fetchSessions();
        } catch (err) {
          console.error('删除会话失败', err);
        }
      }
    });
  }
});
