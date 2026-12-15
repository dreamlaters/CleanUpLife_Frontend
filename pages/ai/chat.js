/**
 * AI 沉浸式全屏对话页（无 TabBar）
 * 支持：SSE 流式输出、停止生成、深度思考计时、切换模型与思考深度、两人共享会话三方气泡区分
 */
const api = require('../../utils/api');
const { modelLabel, getModelSettings } = require('../../utils/chatModels');
const { streamChatMessage } = require('../../utils/chatStream');
const { parseMarkdown } = require('../../utils/markdown');

const EFFORT_OPTIONS = [
  { value: 'medium', shortLabel: 'Medium' },
  { value: 'high', shortLabel: 'High' },
  { value: 'xhigh', shortLabel: 'XHigh' }
];

const EFFORT_LABELS = {
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh'
};

const SENDER_LABELS = {
  Pig: '🐷 猪猪',
  Donkey: '🫏 毛驴',
  Other: '成员'
};

function formatClock(isoStr) {
  if (!isoStr) return '';
  const date = new Date(isoStr);
  if (!Number.isFinite(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '';
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function decorateMessage(msg) {
  const isAssistant = msg.role === 'assistant';
  return {
    ...msg,
    timeText: formatClock(msg.createdAt),
    senderLabel: SENDER_LABELS[msg.sender] || '另一半',
    modelLabel: modelLabel(msg.model),
    effortLabel: msg.reasoningEffort ? (EFFORT_LABELS[msg.reasoningEffort] || msg.reasoningEffort) : '',
    durationText: isAssistant ? formatDuration(msg.durationMs) : '',
    blocks: isAssistant ? parseMarkdown(msg.content || '') : []
  };
}

Page({
  data: {
    statusBarHeight: 20,
    menuReserve: 108,
    keyboardHeight: 0,

    sessionId: '',
    session: {
      id: '',
      title: '新对话',
      isShared: false,
      isOwner: true,
      defaultReasoningEffort: 'high'
    },

    modelOptions: [],
    model: '',
    effortOptions: EFFORT_OPTIONS,
    reasoningEffort: 'high',
    effortLabel: 'High',

    loading: false,
    creating: false,
    messages: [],
    inputText: '',
    canSend: false,

    streaming: false,
    streamingModelLabel: '',
    streamingEffortLabel: '',
    streamingContent: '',
    streamingBlocks: [],
    thinkingSeconds: 0,
    errorMessage: '',
    scrollTop: 0,

    showSettingsSheet: false,
    showRenameModal: false,
    renameTitle: '',
    renaming: false
  },

  onLoad(options = {}) {
    this._pinnedToBottom = true;
    this._scrollCounter = 100000;
    this._lastScrollTop = 0;
    this.initHeaderMetrics();
    const sessionId = options.id ? decodeURIComponent(options.id) : '';
    const app = getApp();
    const pendingSession = app?.globalData?.pendingChatSession;
    const hasSession = pendingSession && pendingSession.id === sessionId;
    const pendingPrompt = hasSession ? app.globalData.pendingChatPrompt || '' : '';
    const pendingConfig = hasSession && app.globalData.pendingChatConfig;

    if (app && app.globalData) {
      app.globalData.pendingChatSession = null;
      app.globalData.pendingChatPrompt = '';
      app.globalData.pendingChatConfig = null;
    }

    const initialSession = hasSession
      ? pendingSession
      : { ...this.data.session, id: sessionId };
    const effort = EFFORT_LABELS[initialSession.defaultReasoningEffort]
      ? initialSession.defaultReasoningEffort
      : 'high';

    this.setData({
      sessionId,
      session: initialSession,
      reasoningEffort: effort,
      effortLabel: EFFORT_LABELS[effort],
      inputText: pendingPrompt,
      canSend: Boolean(pendingPrompt.trim())
    });

    if (sessionId) {
      this.loadModelConfig(pendingConfig);
      this.loadSessionData(sessionId, !hasSession);
    }
  },

  async loadModelConfig(pendingConfig) {
    try {
      const cfg = await (pendingConfig || api.getChatConfig());
      if (this._unloaded) return;
      this._config = cfg;
      this.setData(getModelSettings(cfg, this.data.session.defaultModel));
    } catch (err) {
      console.warn('获取 AI 模型配置失败', err);
    }
  },

  onUnload() {
    this._unloaded = true;
    this._stopThinkingTimer();
    this._clearRenderTimer();
    if (this._abortSyncTimer) {
      clearTimeout(this._abortSyncTimer);
      this._abortSyncTimer = null;
    }
    if (this._streamHandle) {
      this._streamHandle.abort();
      this._streamHandle = null;
    }
  },

  initHeaderMetrics() {
    try {
      const systemInfo = wx.getWindowInfo
        ? wx.getWindowInfo()
        : getApp().getSystemInfo();
      const menuButton = wx.getMenuButtonBoundingClientRect();
      const windowWidth = systemInfo.windowWidth || systemInfo.screenWidth || 375;
      const menuReserve = Math.max(88, windowWidth - menuButton.left + 10);
      this.setData({
        statusBarHeight: systemInfo.statusBarHeight || 20,
        menuReserve
      });
    } catch (_) {
      const systemInfo = getApp().getSystemInfo();
      this.setData({ statusBarHeight: systemInfo.statusBarHeight || 20 });
    }
  },

  stopPropagation() {},

  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.switchTab({ url: '/pages/ai/ai' });
    }
  },

  async loadSessionData(sessionId, needSessionMeta) {
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const tasks = [api.getChatMessages(sessionId)];
      if (needSessionMeta) {
        tasks.push(api.getChatSessions('all'));
      }
      const [messages, allSessions] = await Promise.all(tasks);
      if (this._unloaded || seq !== this._loadSeq || this.data.sessionId !== sessionId) return;

      const patch = {
        messages: (Array.isArray(messages) ? messages : []).map(decorateMessage),
        loading: false,
        scrollTop: this._nextScrollTop()
      };

      if (Array.isArray(allSessions)) {
        const matched = allSessions.find(s => s.id === sessionId);
        if (matched) {
          const effort = EFFORT_LABELS[matched.defaultReasoningEffort]
            ? matched.defaultReasoningEffort
            : 'high';
          patch.session = matched;
          patch.model = getModelSettings(this._config, matched.defaultModel).model;
          patch.reasoningEffort = effort;
          patch.effortLabel = EFFORT_LABELS[effort];
        }
      }

      this._pinnedToBottom = true;
      this.setData(patch);
    } catch (err) {
      if (this._unloaded || seq !== this._loadSeq || this.data.sessionId !== sessionId) return;
      console.error('加载会话消息失败', err);
      this.setData({
        loading: false,
        errorMessage: err?.message || '加载聊天记录失败，请返回重试'
      });
    }
  },

  onMessageScroll(e) {
    const top = e.detail?.scrollTop || 0;
    if (top < this._lastScrollTop - 24) {
      this._pinnedToBottom = false;
    }
    this._lastScrollTop = top;
  },

  onScrollToLower() {
    this._pinnedToBottom = true;
  },

  onTapLink(e) {
    const url = e.currentTarget?.dataset?.url;
    if (!url) return;
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '已复制链接', icon: 'none' })
    });
  },

  onInput(e) {
    const value = e.detail.value || '';
    this.setData({
      inputText: value,
      canSend: Boolean(value.trim()) && !this.data.streaming
    });
  },

  onKeyboardHeightChange(e) {
    const height = (e.detail && e.detail.height) || 0;
    this.setData({ keyboardHeight: height }, () => {
      if (height > 0) this._scrollToBottom();
    });
  },

  onChangeEffort(e) {
    const effort = e.currentTarget.dataset.effort;
    if (!EFFORT_LABELS[effort] || effort === this.data.reasoningEffort) return;
    this.setData({
      reasoningEffort: effort,
      effortLabel: EFFORT_LABELS[effort]
    });
    wx.setStorageSync('ai:preferredEffort', effort);
  },

  onChangeModel(e) {
    const model = e.currentTarget.dataset.model;
    if (!this.data.loading && !this.data.creating && this.data.modelOptions.some(option => option.value === model)) {
      this.setData({ model });
    }
  },

  onSend() {
    if (this.data.streaming || this.data.loading || this.data.creating) return;
    const text = (this.data.inputText || '').trim();
    if (!text || !this.data.sessionId) return;

    const sessionId = this.data.sessionId;
    const effort = this.data.reasoningEffort || 'high';
    const request = { content: text, reasoningEffort: effort };
    if (this.data.model) request.model = this.data.model;
    let activeModel = request.model || '';
    const optimisticUserMsg = decorateMessage({
      id: `local-${Date.now()}`,
      sessionId,
      role: 'user',
      sender: getApp().globalData.player || null,
      isSelf: true,
      ...request,
      createdAt: new Date().toISOString()
    });
    let activeUserMessageId = optimisticUserMsg.id;

    this._pendingStreamText = '';
    this._pinnedToBottom = true;
    this.setData({
      messages: this.data.messages.concat([optimisticUserMsg]),
      inputText: '',
      canSend: false,
      streaming: true,
      streamingModelLabel: modelLabel(activeModel),
      streamingEffortLabel: EFFORT_LABELS[effort],
      streamingContent: '',
      streamingBlocks: [],
      thinkingSeconds: 0,
      errorMessage: '',
      scrollTop: this._nextScrollTop()
    });

    this._startThinkingTimer();

    this._streamHandle = streamChatMessage(
      sessionId,
      request,
      {
        onThinking: (payload) => {
          if (this._unloaded || this.data.sessionId !== sessionId) return;
          activeModel = payload?.model || payload?.userMessage?.model || activeModel;
          const patch = { streamingModelLabel: modelLabel(activeModel) };
          if (payload?.userMessage) {
            const serverMsg = decorateMessage(payload.userMessage);
            const prevId = activeUserMessageId;
            activeUserMessageId = serverMsg.id;
            patch.messages = this.data.messages.map(m => (
              m.id === prevId ? serverMsg : m
            ));
          }
          this.setData(patch);
        },
        onDelta: (delta) => {
          if (this._unloaded || !delta || this.data.sessionId !== sessionId) return;
          this._stopThinkingTimer();
          this._pendingStreamText += delta;
          this._scheduleStreamRender();
        },
        onDone: (payload) => {
          if (this._unloaded || this.data.sessionId !== sessionId) return;
          this._finishStreaming();

          const nextMessages = this.data.messages.slice();
          if (payload?.assistantMessage) {
            nextMessages.push(decorateMessage(payload.assistantMessage));
          } else if (this._pendingStreamText) {
            nextMessages.push(decorateMessage({
              id: `assistant-${Date.now()}`,
              sessionId,
              role: 'assistant',
              isSelf: false,
              content: this._pendingStreamText,
              model: activeModel,
              reasoningEffort: effort,
              createdAt: new Date().toISOString()
            }));
          }

          const patch = {
            messages: nextMessages,
            streaming: false,
            streamingContent: '',
            streamingBlocks: [],
            canSend: Boolean((this.data.inputText || '').trim())
          };
          if (this._pinnedToBottom) {
            patch.scrollTop = this._nextScrollTop();
          }
          if (payload?.session) {
            patch.session = payload.session;
          }
          this.setData(patch);
        },
        onError: (err) => {
          if (this._unloaded || this.data.sessionId !== sessionId) return;
          this._finishStreaming();
          const hasPartial = Boolean(this._pendingStreamText);
          const nextMessages = this.data.messages.slice();
          if (hasPartial) {
            nextMessages.push(decorateMessage({
              id: `partial-${Date.now()}`,
              sessionId,
              role: 'assistant',
              isSelf: false,
              content: this._pendingStreamText,
              model: activeModel,
              reasoningEffort: effort,
              isPartial: true,
              createdAt: new Date().toISOString()
            }));
            this._scheduleServerSync(sessionId);
          } else {
            // 后端在首字前失败会自动回滚该条用户消息，前端同步按最新 ID 移除并恢复输入框方便重发
            const idx = nextMessages.findIndex(m => m.id === activeUserMessageId);
            if (idx !== -1) nextMessages.splice(idx, 1);
          }

          this.setData({
            messages: nextMessages,
            streaming: false,
            streamingContent: '',
            streamingBlocks: [],
            inputText: hasPartial ? this.data.inputText : text,
            canSend: hasPartial ? Boolean((this.data.inputText || '').trim()) : true,
            errorMessage: err?.message || 'AI 回复失败，请稍后重试'
          });
        },
        onAbort: () => {
          if (this._unloaded || this.data.sessionId !== sessionId) return;
          this._finishStreaming();
          const nextMessages = this.data.messages.slice();
          if (this._pendingStreamText) {
            nextMessages.push(decorateMessage({
              id: `aborted-${Date.now()}`,
              sessionId,
              role: 'assistant',
              isSelf: false,
              content: this._pendingStreamText,
              model: activeModel,
              reasoningEffort: effort,
              isPartial: true,
              createdAt: new Date().toISOString()
            }));
          }
          this.setData({
            messages: nextMessages,
            streaming: false,
            streamingContent: '',
            streamingBlocks: [],
            canSend: Boolean((this.data.inputText || '').trim())
          });
          // 等后端 finally 完成部分回复落盘后静默同步，对齐真实服务端消息 ID
          this._scheduleServerSync(sessionId);
        }
      }
    );
  },

  onStopStreaming() {
    if (this._streamHandle) {
      this._streamHandle.abort();
      this._streamHandle = null;
    }
  },

  _startThinkingTimer() {
    this._stopThinkingTimer();
    const startedAt = Date.now();
    this._thinkingTimer = setInterval(() => {
      if (this._unloaded || !this.data.streaming || this.data.streamingContent) {
        this._stopThinkingTimer();
        return;
      }
      const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      if (seconds !== this.data.thinkingSeconds) {
        this.setData({ thinkingSeconds: seconds });
      }
    }, 500);
  },

  _stopThinkingTimer() {
    if (this._thinkingTimer) {
      clearInterval(this._thinkingTimer);
      this._thinkingTimer = null;
    }
  },

  _scheduleStreamRender() {
    if (this._renderTimer) return;
    this._renderTimer = setTimeout(() => {
      this._renderTimer = null;
      if (this._unloaded || !this.data.streaming) return;
      const content = this._pendingStreamText;
      const patch = {
        streamingContent: content,
        streamingBlocks: parseMarkdown(content)
      };
      if (this._pinnedToBottom) {
        patch.scrollTop = this._nextScrollTop();
      }
      this.setData(patch);
    }, 150);
  },

  _clearRenderTimer() {
    if (this._renderTimer) {
      clearTimeout(this._renderTimer);
      this._renderTimer = null;
    }
  },

  _finishStreaming() {
    this._stopThinkingTimer();
    this._clearRenderTimer();
    this._streamHandle = null;
  },

  _nextScrollTop() {
    this._scrollCounter = (this._scrollCounter || 100000) + 1;
    return this._scrollCounter;
  },

  _scrollToBottom() {
    if (!this._pinnedToBottom) return;
    this.setData({ scrollTop: this._nextScrollTop() });
  },

  _scheduleServerSync(sessionId) {
    if (this._abortSyncTimer) {
      clearTimeout(this._abortSyncTimer);
    }
    this._abortSyncTimer = setTimeout(async () => {
      this._abortSyncTimer = null;
      if (this._unloaded || this.data.streaming || this.data.sessionId !== sessionId) return;
      try {
        const messages = await api.getChatMessages(sessionId, { showErrorToast: false });
        if (this._unloaded || this.data.streaming || this.data.sessionId !== sessionId) return;
        if (Array.isArray(messages)) {
          this.setData({ messages: messages.map(decorateMessage) });
        }
      } catch (_) {
        // 静默同步失败时保留本地展示
      }
    }, 500);
  },

  copyMessageText(e) {
    const content = e.currentTarget.dataset.content;
    if (!content) return;
    wx.setClipboardData({
      data: content,
      success: () => wx.showToast({ title: '已复制', icon: 'none' })
    });
  },

  // ==================== 会话设置 ====================

  openSettingsSheet() {
    this.setData({ showSettingsSheet: true });
  },

  closeSettingsSheet() {
    this.setData({ showSettingsSheet: false });
  },

  openRenameModal() {
    this.setData({
      showSettingsSheet: false,
      showRenameModal: true,
      renameTitle: this.data.session.title || ''
    });
  },

  closeRenameModal() {
    this.setData({ showRenameModal: false, renameTitle: '' });
  },

  onRenameInput(e) {
    this.setData({ renameTitle: e.detail.value });
  },

  async submitRename() {
    const title = (this.data.renameTitle || '').trim();
    if (!title) {
      wx.showToast({ title: '请输入标题', icon: 'none' });
      return;
    }
    this.setData({ renaming: true });
    try {
      const updated = await api.updateChatSession(this.data.sessionId, { title });
      this.setData({
        session: updated,
        showRenameModal: false,
        renameTitle: '',
        renaming: false
      });
      wx.showToast({ title: '已重命名', icon: 'success' });
    } catch (err) {
      console.error('重命名失败', err);
      this.setData({ renaming: false });
    }
  },

  async toggleSessionShared() {
    if (!this.data.session.isOwner) return;
    const nextShared = !this.data.session.isShared;
    this.setData({ showSettingsSheet: false });
    try {
      const updated = await api.updateChatSession(this.data.sessionId, { isShared: nextShared });
      this.setData({ session: updated });
      wx.showToast({
        title: nextShared ? '已设为两人共享' : '已改为仅自己可见',
        icon: 'none'
      });
    } catch (err) {
      console.error('切换共享失败', err);
    }
  },

  async createFreshSession() {
    if (this.data.creating || this.data.loading) return;
    this.setData({ showSettingsSheet: false, creating: true });
    if (this.data.streaming) {
      this.onStopStreaming();
    }
    try {
      const model = this.data.model;
      const request = {
        isShared: this.data.session.isShared,
        reasoningEffort: this.data.reasoningEffort
      };
      if (model) request.model = model;
      const created = await api.createChatSession(request);
      if (this._unloaded) return;
      this._loadSeq = (this._loadSeq || 0) + 1;
      this._pinnedToBottom = true;
      this.setData({
        sessionId: created.id,
        session: created,
        model: getModelSettings(this._config, created.defaultModel || model).model,
        messages: [],
        inputText: '',
        canSend: false,
        errorMessage: ''
      });
    } catch (err) {
      console.error('创建新对话失败', err);
    } finally {
      if (!this._unloaded) this.setData({ creating: false });
    }
  },

  confirmDeleteSession() {
    if (!this.data.session.isOwner) return;
    this.setData({ showSettingsSheet: false });
    wx.showModal({
      title: '删除对话',
      content: `确定要删除「${this.data.session.title}」吗？`,
      confirmColor: '#b85c52',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await api.deleteChatSession(this.data.sessionId, { showLoading: true, loadingText: '删除中...' });
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => this.goBack(), 300);
        } catch (err) {
          console.error('删除会话失败', err);
        }
      }
    });
  }
});
