/**
 * 微信小程序 SSE 流式聊天客户端
 * - 纯 JS 增量 UTF-8 解码，安全处理跨分片多字节中文与 Emoji
 * - 支持 SSE event/data 帧解析、401 登录刷新与主动 abort 停止生成
 */
const api = require('./api');

/**
 * 创建增量 UTF-8 解码器（不依赖宿主环境是否提供 TextDecoder）
 */
function createUtf8Decoder() {
  let pending = [];

  function decodeBytes(bytes, flush = false) {
    const merged = pending.length ? pending.concat(Array.from(bytes)) : Array.from(bytes);
    pending = [];

    let result = '';
    let i = 0;
    const len = merged.length;

    while (i < len) {
      const b0 = merged[i];
      if (b0 < 0x80) {
        result += String.fromCharCode(b0);
        i += 1;
      } else if ((b0 & 0xe0) === 0xc0) {
        if (i + 1 >= len) {
          if (!flush) {
            pending = merged.slice(i);
            break;
          }
          result += '\uFFFD';
          break;
        }
        const b1 = merged[i + 1];
        const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
        result += String.fromCharCode(cp);
        i += 2;
      } else if ((b0 & 0xf0) === 0xe0) {
        if (i + 2 >= len) {
          if (!flush) {
            pending = merged.slice(i);
            break;
          }
          result += '\uFFFD';
          break;
        }
        const b1 = merged[i + 1];
        const b2 = merged[i + 2];
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        result += String.fromCharCode(cp);
        i += 3;
      } else if ((b0 & 0xf8) === 0xf0) {
        if (i + 3 >= len) {
          if (!flush) {
            pending = merged.slice(i);
            break;
          }
          result += '\uFFFD';
          break;
        }
        const b1 = merged[i + 1];
        const b2 = merged[i + 2];
        const b3 = merged[i + 3];
        let cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        cp -= 0x10000;
        result += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        i += 4;
      } else {
        result += '\uFFFD';
        i += 1;
      }
    }

    return result;
  }

  return {
    push(chunk) {
      if (!chunk) return '';
      if (typeof chunk === 'string') return chunk;
      const bytes = chunk instanceof Uint8Array
        ? chunk
        : new Uint8Array(chunk);
      return decodeBytes(bytes, false);
    },
    flush() {
      return decodeBytes([], true);
    }
  };
}

/**
 * 创建 SSE 帧解析器，兼容 \r\n 与 \n、跨 chunk 拆分的事件帧
 */
function createSseParser(onEvent) {
  let buffer = '';

  function dispatchFrame(rawFrame) {
    const trimmed = rawFrame.trim();
    if (!trimmed) return;

    let eventType = 'message';
    const dataLines = [];

    const lines = rawFrame.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventType = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (!dataLines.length) return;
    const rawData = dataLines.join('\n');
    let parsed = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch (_) {
      // 保留原始字符串
    }
    onEvent(eventType, parsed);
  }

  return {
    push(text) {
      if (!text) return;
      buffer += text.replace(/\r\n/g, '\n');

      let sepIndex = buffer.indexOf('\n\n');
      while (sepIndex !== -1) {
        const frame = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);
        dispatchFrame(frame);
        sepIndex = buffer.indexOf('\n\n');
      }
    },
    flush() {
      if (buffer.trim()) {
        dispatchFrame(buffer);
      }
      buffer = '';
    }
  };
}

/**
 * 发起流式 AI 聊天请求（SSE）
 * @returns {{ abort: Function }}
 */
function streamChatMessage(sessionId, payload, callbacks = {}) {
  const {
    timeout = 180000,
    onThinking,
    onDelta,
    onDone,
    onError,
    onAbort
  } = callbacks;

  const app = getApp();
  let aborted = false;
  let finished = false;
  let requestTask = null;
  let receivedChunk = false;

  const decoder = createUtf8Decoder();
  const parser = createSseParser((eventType, data) => {
    if (aborted) return;
    if (eventType === 'thinking' && onThinking) {
      onThinking(data);
    } else if (eventType === 'delta' && onDelta) {
      onDelta(data?.content || '');
    } else if (eventType === 'done') {
      finished = true;
      if (onDone) onDone(data);
    } else if (eventType === 'error') {
      finished = true;
      const err = new Error(data?.message || 'AI 回复失败，请稍后重试');
      if (onError) onError(err);
    }
  });

  const emitError = (err) => {
    if (aborted || finished) return;
    finished = true;
    if (onError) onError(err);
  };

  const loginReady = app._loginPromise || app.login();
  loginReady.then(() => {
    if (aborted) return;

    const url = `${api.BASE_URL}/Chat/sessions/${encodeURIComponent(sessionId)}/messages/stream`;
    requestTask = wx.request({
      url,
      method: 'POST',
      data: payload,
      timeout,
      enableChunked: true,
      header: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'X-Auth-Token': app.globalData.token || ''
      },
      success: (res) => {
        if (aborted) return;

        if (res.statusCode === 401) {
          api.refreshLogin(app).catch(() => {});
          emitError(new Error('登录状态已刷新，请重新发送'));
          return;
        }
        if (res.statusCode === 403) {
          if (res.data && typeof res.data === 'object' && res.data.message) {
            emitError(new Error(res.data.message));
          } else {
            wx.redirectTo({ url: '/pages/blocked/blocked' });
            emitError(new Error('无权限访问'));
          }
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let message = 'AI 响应失败，请稍后重试';
          if (res.data && typeof res.data === 'object' && res.data.message) {
            message = res.data.message;
          } else if (typeof res.data === 'string') {
            try {
              const parsed = JSON.parse(res.data);
              if (parsed?.message) message = parsed.message;
            } catch (_) {
              // ignore
            }
          }
          const err = new Error(message);
          err.statusCode = res.statusCode;
          emitError(err);
          return;
        }

        // 部分低版本或测试环境未触发 onChunkReceived 时，兼容直接解析 res.data
        if (!receivedChunk && res.data) {
          const text = typeof res.data === 'string'
            ? res.data
            : decoder.push(res.data);
          parser.push(text);
        }
        parser.push(decoder.flush());
        parser.flush();

        if (!finished && onDone) {
          finished = true;
          onDone(null);
        }
      },
      fail: (err) => {
        if (aborted) return;
        const msg = err && err.errMsg && err.errMsg.includes('abort')
          ? '已停止生成'
          : '网络连接中断，请检查网络后重试';
        emitError(new Error(msg));
      }
    });

    if (requestTask && typeof requestTask.onChunkReceived === 'function') {
      requestTask.onChunkReceived((res) => {
        if (aborted || !res || !res.data) return;
        receivedChunk = true;
        const text = decoder.push(res.data);
        if (text) {
          parser.push(text);
        }
      });
    }
  }).catch((err) => {
    emitError(err instanceof Error ? err : new Error('登录失败，请重试'));
  });

  return {
    abort() {
      if (aborted) return;
      aborted = true;
      if (requestTask && typeof requestTask.abort === 'function') {
        try {
          requestTask.abort();
        } catch (_) {
          // ignore
        }
      }
      if (onAbort) onAbort();
    }
  };
}

module.exports = {
  createUtf8Decoder,
  createSseParser,
  streamChatMessage
};
