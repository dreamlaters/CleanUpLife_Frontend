/**
 * API 请求封装模块
 * 统一处理网络请求、错误处理和 loading 状态
 */

const BASE_URL = 'https://cleanuplife-eudgakdhcwcpfjb0.japanwest-01.azurewebsites.net';
const NETWORK_RETRY_DELAYS = [600, 1500];
let lastNetworkErrorToastAt = 0;
let reloginPromise = null;

const showNetworkErrorOnce = () => {
  const now = Date.now();
  if (now - lastNetworkErrorToastAt < 3000) return;
  lastNetworkErrorToastAt = now;
  wx.showToast({ title: '网络不稳定，请稍后重试', icon: 'none' });
};

const refreshLogin = (app) => {
  if (reloginPromise) return reloginPromise;

  app._loginPromise = null;
  reloginPromise = app.login().then(
    result => {
      reloginPromise = null;
      return result;
    },
    error => {
      reloginPromise = null;
      throw error;
    }
  );
  return reloginPromise;
};

/**
 * 发起 HTTP 请求
 * @param {Object} options 请求配置
 * @param {string} options.url 请求路径 (不含 BASE_URL)
 * @param {string} options.method 请求方法 GET/POST/PUT/DELETE
 * @param {Object} options.data 请求数据
 * @param {boolean} options.showLoading 是否显示 loading，默认 true
 * @param {boolean} options.showErrorToast 是否显示请求错误提示，默认 true
 * @param {string} options.loadingText loading 文本，默认 '加载中...'
 * @returns {Promise} 返回 Promise
 */
const request = (options) => {
  const app = getApp();

  // 确保登录完成后再发请求（跳过登录接口本身）
  const loginReady = (options.skipAuth || options.url === '/OpenId/wechat')
    ? Promise.resolve()
    : (app._loginPromise || app.login());

  return loginReady.then(() => {
    return new Promise((resolve, reject) => {
      const {
        url,
        method = 'GET',
        data = {},
        showLoading = true,
        showErrorToast = true,
        redirectOnForbidden = true,
        loadingText = '加载中...'
      } = options;

      if (showLoading) {
        wx.showLoading({ title: loadingText });
      }

      wx.request({
        url: `${BASE_URL}${url}`,
        method,
        data,
        header: {
          'content-type': 'application/json',
          'X-Auth-Token': app.globalData.token || ''
        },
        success: (res) => {
          if (res.statusCode === 401) {
            // token 过期或无效。并发请求共用一次重新登录。
            const retryCount = options._retryCount || 0;
            if (retryCount >= 3) {
              reject(new Error('认证失败，请重新打开小程序'));
              return;
            }
            console.warn('Token 无效，正在重新登录...');
            refreshLogin(app).then(() => {
              if (method !== 'GET') {
                wx.showToast({ title: '登录已刷新，请重新操作', icon: 'none' });
                reject(new Error('登录状态已刷新，请重新操作'));
                return;
              }
              request({
                ...options,
                showLoading: false,
                _retryCount: retryCount + 1
              }).then(resolve).catch(reject);
            }).catch((err) => {
              reject(err);
            });
            return;
          }
          if (res.statusCode === 403) {
            if (redirectOnForbidden) {
              wx.redirectTo({ url: '/pages/blocked/blocked' });
              reject(new Error('无权限访问'));
              return;
            }
            const errorMsg = res.data?.message || '无权访问该内容';
            if (showErrorToast) {
              wx.showToast({ title: errorMsg, icon: 'none' });
            }
            const error = new Error(errorMsg);
            error.statusCode = 403;
            error.data = res.data;
            reject(error);
            return;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(res.data);
          } else if (res.statusCode === 409) {
            const error = new Error(res.data?.message || '发现重复记录');
            error.statusCode = 409;
            error.data = res.data;
            reject(error);
          } else {
            const errorMsg = res.data?.message || '请求失败';
            if (showErrorToast) {
              wx.showToast({ title: errorMsg, icon: 'error' });
            }
            const error = new Error(errorMsg);
            error.statusCode = res.statusCode;
            error.data = res.data;
            reject(error);
          }
        },
        fail: (err) => {
          const retryCount = options._networkRetryCount || 0;
          const canRetry = method === 'GET' && retryCount < NETWORK_RETRY_DELAYS.length;
          console.warn('API 网络请求失败', {
            url,
            method,
            retryCount,
            error: err && err.errMsg
          });

          if (canRetry) {
            setTimeout(() => {
              request({
                ...options,
                showLoading: false,
                _networkRetryCount: retryCount + 1
              }).then(resolve).catch(reject);
            }, NETWORK_RETRY_DELAYS[retryCount]);
            return;
          }

          if (showErrorToast) {
            showNetworkErrorOnce();
          }
          reject(err);
        },
        complete: () => {
          if (showLoading) {
            wx.hideLoading();
          }
        }
      });
    });
  });
};

/**
 * GET 请求
 */
const get = (url, options = {}) => {
  return request({ url, method: 'GET', ...options });
};

/**
 * POST 请求
 */
const post = (url, data, options = {}) => {
  return request({ url, method: 'POST', data, ...options });
};

/**
 * PUT 请求
 */
const put = (url, data, options = {}) => {
  return request({ url, method: 'PUT', data, ...options });
};

/**
 * PATCH 请求
 */
const patch = (url, data, options = {}) => {
  return request({ url, method: 'PATCH', data, ...options });
};

/**
 * DELETE 请求
 */
const del = (url, options = {}) => {
  return request({ url, method: 'DELETE', data: options.data, ...options });
};

// ==================== 业务 API ====================

/**
 * 获取首页摘要；sections 省略时加载全部模块，传数组时只重试指定模块。
 * 非认证 HTTP 失败响应仍会 reject，并保留 statusCode 和 data，供首页呈现部分失败。
 */
const getHomeDashboard = (year, sections = null, options = {}) => {
  const selector = sections && sections.length
    ? `&sections=${encodeURIComponent(sections.join(','))}`
    : '';
  return get(`/Home/dashboard?year=${encodeURIComponent(year)}${selector}`, {
    showLoading: false,
    showErrorToast: false,
    ...options
  });
};

/**
 * 获取物品列表
 */
const getProductList = (options = {}) => {
  return get('/Products', { showLoading: false, ...options }).then(data => ({ data }));
};

/**
 * 获取待购列表
 */
const getToBuyList = (options = {}) => {
  return get('/ToBuy', { showLoading: false, ...options }).then(data => ({ data }));
};

/**
 * 获取出行列表
 */
const getTravelList = (options = {}) => {
  return get('/Travel', { showLoading: false, ...options }).then(data => ({ data }));
};

/**
 * 获取想去的地方列表（pending状态）
 */
const getPendingTravelList = (options = {}) => {
  return get('/Travel/status/Pending', { showLoading: false, ...options }).then(data => ({ data }));
};

/**
 * 获取物品摘要（总数 + 过期 + 即将过期）
 */
const getProductsSummary = (options = {}) => {
  return get('/Products/summary', { showLoading: false, ...options });
};

/**
 * 获取每只猫最新体重记录
 */
const getWeightLatest = (options = {}) => {
  return get('/Weight/latest', { showLoading: false, ...options });
};

// ==================== 姨妈记录 API ====================

/**
 * 获取姨妈记录列表
 */
const getPeriodList = (options = {}) => {
  return get('/Period/list', { showLoading: false, ...options }).then(data => ({ data }));
};

/**
 * 获取姨妈统计信息
 */
const getPeriodStats = (options = {}) => {
  return get('/Period/stats', { showLoading: false, ...options });
};

/**
 * 获取最新姨妈记录
 */
const getLatestPeriod = (options = {}) => {
  return get('/Period/latest', { showLoading: false, ...options });
};

/**
 * 记录姨妈开始
 */
const recordPeriodStart = (startDate, notes = '', options = {}) => {
  return post('/Period/start', { startDate, notes }, options);
};

/**
 * 记录姨妈结束
 */
const recordPeriodEnd = (id, endDate, options = {}) => {
  return post(`/Period/${id}/end`, { endDate }, options);
};

/**
 * 更新姨妈记录
 */
const updatePeriod = (id, data, options = {}) => {
  return put(`/Period/${id}`, data, options);
};

/**
 * 删除姨妈记录
 */
const deletePeriod = (id, options = {}) => {
  return del(`/Period/${id}`, options);
};

// ==================== 体检记录 API ====================

/**
 * 获取体检记录列表
 */
const getCheckupList = (owner, options = {}) => {
  const url = owner ? `/HealthCheckup/list?owner=${owner}` : '/HealthCheckup/list';
  return get(url, { showLoading: false, ...options });
};

/**
 * 获取单条体检记录
 */
const getCheckupById = (id, options = {}) => {
  return get(`/HealthCheckup/${id}`, { showLoading: false, ...options });
};

/**
 * 创建体检记录
 */
const createCheckup = (data, options = {}) => {
  return post('/HealthCheckup', data, options);
};

/**
 * 更新体检记录
 */
const updateCheckup = (id, data, options = {}) => {
  return put(`/HealthCheckup/${id}`, data, options);
};

/**
 * 删除体检记录
 */
const deleteCheckup = (id, options = {}) => {
  return del(`/HealthCheckup/${id}`, options);
};

/**
 * 获取体检检查项元数据定义（参考范围、单位等）
 */
const getCheckupMetadata = (options = {}) => {
  return get('/CheckupMetadata', { showLoading: false, ...options });
};

// ==================== 陪玩记录 API ====================

/**
 * 获取当前账号的陪玩状态（是否进行中 + 已进行秒数 + 身份）
 */
const getPlayStatus = (options = {}) => {
  return get('/Play/status', { showLoading: false, ...options });
};

/**
 * 开始陪玩（服务端记录当前时间，身份由 openid 自动识别）
 */
const startPlay = (options = {}) => {
  return post('/Play/start', {}, options);
};

/**
 * 结束陪玩
 */
const endPlay = (options = {}) => {
  return post('/Play/end', {}, options);
};

/**
 * 获取最近陪玩记录
 */
const getPlayList = (options = {}) => {
  return get('/Play/list', { showLoading: false, ...options });
};

/**
 * 获取陪玩统计（近 7 / 30 / 365 天，猪 / 驴 / 其他）
 */
const getPlayStats = (options = {}) => {
  return get('/Play/stats', { showLoading: false, ...options });
};

/**
 * 修正陪玩记录的开始 / 结束时间
 */
const updatePlay = (id, data, options = {}) => {
  return put(`/Play/${id}`, data, options);
};

/**
 * 删除陪玩记录（也用于"放弃"进行中的会话）
 */
const deletePlay = (id, options = {}) => {
  return del(`/Play/${id}`, options);
};

// ==================== AI 聊天 API ====================

/**
 * 获取 AI 聊天配置（可用状态、默认推理深度、支持档位、当前用户身份）
 */
const getChatConfig = (options = {}) => {
  return get('/Chat/config', {
    showLoading: false,
    showErrorToast: false,
    redirectOnForbidden: false,
    ...options
  });
};

/**
 * 获取聊天会话列表（scope: all | mine | shared）
 */
const getChatSessions = (scope = 'all', options = {}) => {
  return get(`/Chat/sessions?scope=${encodeURIComponent(scope)}`, {
    showLoading: false,
    redirectOnForbidden: false,
    ...options
  });
};

/**
 * 创建新会话
 */
const createChatSession = (data = {}, options = {}) => {
  return post('/Chat/sessions', data, {
    showLoading: false,
    redirectOnForbidden: false,
    ...options
  });
};

/**
 * 更新会话（标题、共享状态、默认推理深度）
 */
const updateChatSession = (sessionId, data, options = {}) => {
  return patch(`/Chat/sessions/${encodeURIComponent(sessionId)}`, data, {
    showLoading: false,
    redirectOnForbidden: false,
    ...options
  });
};

/**
 * 删除会话（软删除）
 */
const deleteChatSession = (sessionId, options = {}) => {
  return del(`/Chat/sessions/${encodeURIComponent(sessionId)}`, {
    redirectOnForbidden: false,
    ...options
  });
};

/**
 * 获取会话消息列表
 */
const getChatMessages = (sessionId, options = {}) => {
  return get(`/Chat/sessions/${encodeURIComponent(sessionId)}/messages`, {
    showLoading: false,
    redirectOnForbidden: false,
    ...options
  });
};

/**
 * 非流式发送聊天消息（降级兜底）
 */
const sendChatMessage = (sessionId, data, options = {}) => {
  return post(`/Chat/sessions/${encodeURIComponent(sessionId)}/messages`, data, {
    showLoading: false,
    showErrorToast: false,
    redirectOnForbidden: false,
    ...options
  });
};

module.exports = {
  BASE_URL,
  request,
  refreshLogin,
  get,
  post,
  put,
  patch,
  del,
  getHomeDashboard,
  getProductList,
  getProductsSummary,
  getWeightLatest,
  getToBuyList,
  getTravelList,
  getPendingTravelList,
  // 姨妈记录
  getPeriodList,
  getPeriodStats,
  getLatestPeriod,
  recordPeriodStart,
  recordPeriodEnd,
  updatePeriod,
  deletePeriod,
  // 体检记录
  getCheckupList,
  getCheckupById,
  createCheckup,
  updateCheckup,
  deleteCheckup,
  getCheckupMetadata,
  // 陪玩记录
  getPlayStatus,
  startPlay,
  endPlay,
  getPlayList,
  getPlayStats,
  updatePlay,
  deletePlay,
  // AI 聊天
  getChatConfig,
  getChatSessions,
  createChatSession,
  updateChatSession,
  deleteChatSession,
  getChatMessages,
  sendChatMessage
};
