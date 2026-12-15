const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createHarness, flush } = require('./mini-program-harness');

const root = path.join(__dirname, '..');
const { createUtf8Decoder, createSseParser, resolveStreamTimeout } = require(path.join(root, 'utils', 'chatStream.js'));
const { parseMarkdown } = require(path.join(root, 'utils', 'markdown.js'));

test('UTF-8 decoder preserves multi-byte Chinese and Emoji split across arbitrary chunk boundaries', () => {
  const sample = '你好，猪猪🐷和毛驴🫏！今天也要开心✨';
  const fullBytes = Buffer.from(sample, 'utf8');
  const decoder = createUtf8Decoder();

  let decoded = '';
  // 每次只喂 1~2 个字节，强制在多字节字符中间断开
  for (let i = 0; i < fullBytes.length; i += 2) {
    const slice = fullBytes.subarray(i, Math.min(i + 2, fullBytes.length));
    decoded += decoder.push(new Uint8Array(slice));
  }
  decoded += decoder.flush();

  assert.equal(decoded, sample);
});

test('SSE parser handles split frames, CRLF endings, and JSON events', () => {
  const events = [];
  const parser = createSseParser((type, data) => events.push({ type, data }));

  parser.push('event: thinking\r\ndata: {"reasoningEffort":"high"}\r\n\r\n');
  parser.push('event: delta\ndata: {"con');
  parser.push('tent":"你好"}\n\nevent: done\ndata: {"ok":true}\n\n');
  parser.flush();

  assert.deepEqual(events, [
    { type: 'thinking', data: { reasoningEffort: 'high' } },
    { type: 'delta', data: { content: '你好' } },
    { type: 'done', data: { ok: true } }
  ]);
});

test('streamChatMessage sends model and reasoningEffort with enableChunked, streams chunks, and supports abort', async () => {
  let capturedReq = null;
  let chunkCb = null;
  let aborted = false;

  const mockWx = {
    request(options) {
      capturedReq = options;
      return {
        onChunkReceived(cb) { chunkCb = cb; },
        abort() { aborted = true; }
      };
    },
    redirectTo() {},
    showToast() {},
    showLoading() {},
    hideLoading() {}
  };

  const mockApp = {
    _loginPromise: Promise.resolve(),
    login: () => Promise.resolve(),
    globalData: { token: 'test-token', player: 'Pig' }
  };

  const sandbox = {
    wx: mockWx,
    getApp: () => mockApp,
    console,
    setTimeout,
    clearTimeout,
    Uint8Array,
    encodeURIComponent,
    module: { exports: {} },
    exports: {}
  };
  sandbox.require = (id) => {
    if (id === './api') {
      return {
        BASE_URL: 'https://example.test',
        refreshLogin: () => Promise.resolve()
      };
    }
    return require(id);
  };

  const code = fs.readFileSync(path.join(root, 'utils', 'chatStream.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'chatStream.js' });

  const deltas = [];
  let donePayload = null;
  let onAbortCalled = false;

  const handle = sandbox.module.exports.streamChatMessage(
    'session-1',
    { content: '你好', reasoningEffort: 'xhigh', model: 'gpt-6.2-astra' },
    {
      onDelta: (d) => deltas.push(d),
      onDone: (p) => { donePayload = p; },
      onAbort: () => { onAbortCalled = true; }
    }
  );

  await Promise.resolve();
  assert.ok(capturedReq);
  assert.equal(capturedReq.url, 'https://example.test/Chat/sessions/session-1/messages/stream');
  assert.equal(capturedReq.enableChunked, true);
  assert.equal(capturedReq.header['X-Auth-Token'], 'test-token');
  assert.deepEqual(capturedReq.data, { content: '你好', reasoningEffort: 'xhigh', model: 'gpt-6.2-astra' });

  const sseChunk = Buffer.from(
    'event: delta\ndata: {"content":"第一"}\n\nevent: delta\ndata: {"content":"第二"}\n\nevent: done\ndata: {"session":{"id":"session-1"}}\n\n',
    'utf8'
  );
  chunkCb({ data: sseChunk.buffer.slice(sseChunk.byteOffset, sseChunk.byteOffset + sseChunk.byteLength) });

  assert.deepEqual(deltas, ['第一', '第二']);
  assert.deepEqual(structuredClone(donePayload), { session: { id: 'session-1' } });

  handle.abort();
  assert.equal(aborted, true);
  assert.equal(onAbortCalled, true);
});

const sol = 'gpt-6.2-sol';
const astra = 'gpt-6.2-astra';
const config = { models: [astra, sol], defaultModel: sol };
const tap = dataset => ({ currentTarget: { dataset } });

function loadAiPage(h, name) {
  const filename = path.join(root, 'pages', 'ai', `${name}.js`);
  let page;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page(definition) { page = definition; },
    getApp: () => h.app,
    wx: { getStorageSync() {}, setStorageSync() {}, navigateTo() {} },
    require(id) {
      if (id === '../../utils/api') return h.api;
      if (id === '../../utils/chatStream') {
        return {
          streamChatMessage(sessionId, request, callbacks) {
            h.stream = { sessionId, request: structuredClone(request), ...callbacks };
            return { abort: callbacks.onAbort };
          }
        };
      }
      return require(path.resolve(path.dirname(filename), id));
    },
    console, setInterval, clearInterval, setTimeout, clearTimeout
  }, { filename });
  page.setData = (patch, cb) => {
    Object.assign(page.data, structuredClone(patch));
    if (cb) cb();
  };
  return page;
}

test('hub honors config, uses the starter selection, and shares config and session with chat', async t => {
  const h = createHarness();
  const hub = loadAiPage(h, 'ai');
  hub.onLoad();
  await flush();
  h.respond(0, 200, { ...config, models: [astra, sol, astra, '', null] });
  await flush();
  assert.equal(hub.data.model, sol);
  assert.deepEqual(hub.data.modelOptions.map(o => o.value), [astra, sol]);
  hub.onSelectModel(tap({ model: astra }));
  hub.onSelectEffort(tap({ effort: 'medium' }));
  const creating = hub.onTapStarter(tap({ prompt: '周末去哪儿？' }));
  hub.startNewChat();
  await flush();
  assert.equal(h.requests.length, 2);
  assert.deepEqual(structuredClone(h.requests[1].data), { model: astra, reasoningEffort: 'medium', isShared: false });
  h.respond(1, 200, { id: 's', defaultModel: astra, defaultReasoningEffort: 'medium', isShared: false });
  await creating;

  const chat = loadAiPage(h, 'chat');
  t.after(() => chat.onUnload());
  chat.onLoad({ id: 's' });
  await flush();
  assert.deepEqual(h.requests.map(r => new URL(r.url).pathname), ['/Chat/config', '/Chat/sessions', '/Chat/sessions/s/messages']);
  h.respond(2, 200, [{ role: 'assistant', content: '旧回复' }, { role: 'assistant', content: '另一条', model: sol }]);
  await flush();
  assert.equal(chat.data.model, astra);
  assert.deepEqual(chat.data.messages.map(m => m.modelLabel), ['', 'GPT-6.2 Sol']);
  chat.onSend();
  assert.deepEqual(h.stream.request, { content: '周末去哪儿？', model: astra, reasoningEffort: 'medium' });
  chat.onChangeModel(tap({ model: sol }));
  chat.onChangeEffort(tap({ effort: 'xhigh' }));
  assert.equal(chat.data.streamingModelLabel, 'GPT-6.2 Astra');
  assert.equal(chat.data.streamingEffortLabel, 'Medium');
  h.stream.onDone({
    session: { id: 's', defaultModel: astra, isShared: false },
    assistantMessage: { role: 'assistant', content: '去公园', model: astra }
  });
  assert.deepEqual(chat.data.messages.filter(m => m.role === 'assistant').map(m => m.modelLabel), ['', 'GPT-6.2 Sol', 'GPT-6.2 Astra']);
  chat.onInput({ detail: { value: '还有呢？' } });
  chat.onSend();
  assert.deepEqual(h.stream.request, { content: '还有呢？', model: sol, reasoningEffort: 'xhigh' });
  h.stream.onDelta('去看展');
  chat.onChangeModel(tap({ model: astra }));
  chat.onStopStreaming();
  assert.equal(chat.data.messages.at(-1).model, sol);
  const fresh = chat.createFreshSession();
  chat.createFreshSession();
  await flush();
  assert.equal(h.requests.length, 4);
  assert.deepEqual(structuredClone(h.requests[3].data), { model: astra, reasoningEffort: 'xhigh', isShared: false });
  h.respond(3, 200, { id: 'new', defaultModel: astra });
  await fresh;
  assert.equal(chat.data.model, astra);
  assert.equal(chat.data.messages.length, 0);
});

test('opening history while config is in flight reuses the request and keeps the session deployment', async t => {
  const h = createHarness();
  const hub = loadAiPage(h, 'ai');
  hub.onLoad();
  hub.onShow();
  await flush();
  h.respond(1, 200, [{ id: 's', defaultModel: 'custom-deployment' }]);
  await flush();
  assert.equal(hub.data.sessions[0].modelLabel, 'custom-deployment');
  hub.openSession(tap({ id: 's' }));
  const chat = loadAiPage(h, 'chat');
  t.after(() => chat.onUnload());
  chat.onLoad({ id: 's' });
  await flush();
  assert.deepEqual(h.requests.map(r => new URL(r.url).pathname), ['/Chat/config', '/Chat/sessions', '/Chat/sessions/s/messages']);
  h.respond(2, 200, [{ role: 'assistant', model: 'retired', content: '旧回复' }]);
  await flush();
  assert.equal(chat.data.messages[0].modelLabel, 'retired');
  h.respond(0, 200, { models: [sol, 'custom-deployment'], defaultModel: sol });
  await flush();
  assert.equal(chat.data.model, 'custom-deployment');
  assert.equal(hub.data.model, sol);
});

test('direct chat restores the session model regardless of config arrival order and ignores stale navigation', async t => {
  for (const configFirst of [true, false]) {
    const h = createHarness();
    h.app.globalData.pendingChatSession = { id: 'other' };
    h.app.globalData.pendingChatPrompt = '不应带入';
    h.app.globalData.pendingChatConfig = { models: [sol] };
    const chat = loadAiPage(h, 'chat');
    t.after(() => chat.onUnload());
    chat.onLoad({ id: 's' });
    await flush();
    assert.deepEqual(h.requests.map(r => new URL(r.url).pathname), ['/Chat/config', '/Chat/sessions/s/messages', '/Chat/sessions']);
    if (configFirst) h.respond(0, 200, config);
    await flush();
    h.respond(1, 200, []);
    h.respond(2, 200, [{ id: 's', defaultModel: astra }]);
    await flush();
    if (!configFirst) h.respond(0, 200, config);
    await flush();
    assert.equal(chat.data.inputText, '');
    assert.equal(chat.data.model, astra);
    chat.onChangeModel(tap({ model: 'unlisted' }));
    chat.onInput({ detail: { value: '你好' } });
    chat.onSend();
    assert.equal(h.stream.request.model, astra);
    h.stream.onThinking({ userMessage: { id: 'u', role: 'user', model: sol } });
    assert.equal(chat.data.streamingModelLabel, 'GPT-6.2 Sol');
    h.stream.onDelta('部分回复');
    h.stream.onError(new Error('中断'));
    assert.equal(chat.data.messages.at(-1).model, sol);
  }
});

test('legacy config omits model on creation and send, even with an unlisted session default', async t => {
  const h = createHarness();
  const hub = loadAiPage(h, 'ai');
  hub.onLoad();
  const creating = hub.startNewChat();
  await flush();
  h.respond(0, 200, { enabled: true });
  await flush();
  assert.equal(hub.data.modelOptions.length, 0);
  assert.equal('model' in h.requests[1].data, false);
  h.respond(1, 200, { id: 'legacy', defaultModel: astra });
  await creating;
  const chat = loadAiPage(h, 'chat');
  t.after(() => chat.onUnload());
  chat.onLoad({ id: 'legacy' });
  await flush();
  h.respond(2, 200, []);
  await flush();
  assert.equal(chat.data.modelOptions.length, 0);
  chat.onInput({ detail: { value: '你好' } });
  chat.onSend();
  assert.equal('model' in h.stream.request, false);
  assert.equal(chat.data.streamingModelLabel, '');
  h.stream.onDone({ assistantMessage: { role: 'assistant', content: '你好' } });
  assert.equal(chat.data.messages.at(-1).modelLabel, '');
});

test('non-streaming send forwards the full deployment name with reasoning effort', async () => {
  const h = createHarness();
  const request = { content: '你好', model: astra, reasoningEffort: 'high' };
  const sent = h.api.sendChatMessage('s', request);
  await flush();
  assert.equal(new URL(h.requests[0].url).pathname, '/Chat/sessions/s/messages');
  assert.deepEqual(h.requests[0].data, request);
  h.respond(0, 200, { assistantMessage: { model: astra } });
  assert.equal((await sent).assistantMessage.model, astra);
});

test('parseMarkdown parses headings, lists, code blocks, quotes, and inline bold/code', () => {
  const md = [
    '## 结论',
    '这是一个 **加粗** 和 `inline` 段落。',
    '- 第一点',
    '1. 步骤一',
    '> 引用内容',
    '```js',
    'const x = 1;',
    '```'
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].level, 2);
  assert.equal(blocks[1].type, 'paragraph');
  assert.deepEqual(blocks[1].spans.map(s => s.type), ['text', 'bold', 'text', 'code', 'text']);
  assert.equal(blocks[2].type, 'bullet');
  assert.equal(blocks[3].type, 'ordered');
  assert.equal(blocks[3].marker, '1.');
  assert.equal(blocks[4].type, 'quote');
  assert.equal(blocks[5].type, 'code');
  assert.equal(blocks[5].lang, 'js');
  assert.equal(blocks[5].text, 'const x = 1;');
});

test('app.json defines the 5-Tab IA with AI in center C-position and Record tab', () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const tabs = appJson.tabBar.list.map(t => ({ text: t.text, pagePath: t.pagePath }));

  assert.deepEqual(tabs, [
    { text: '首页', pagePath: 'pages/home/home' },
    { text: '物品', pagePath: 'pages/items/items' },
    { text: 'AI', pagePath: 'pages/ai/ai' },
    { text: '记录', pagePath: 'pages/record/record' },
    { text: '计划', pagePath: 'pages/plan/plan' }
  ]);
  assert.ok(appJson.pages.includes('pages/ai/ai'));
  assert.ok(appJson.pages.includes('pages/ai/chat'));
});

test('record page switches between cat and health tabs, pauses cat timer, and honors targetRecordTab', () => {
  let definition;
  const storage = {};
  const paused = [];
  const refreshed = [];

  const mockApp = {
    getSystemInfo: () => ({ statusBarHeight: 24 }),
    globalData: { targetRecordTab: 'period' }
  };

  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages', 'record', 'record.js'), 'utf8'), {
    Page(def) { definition = def; },
    getApp: () => mockApp,
    wx: {
      getStorageSync: (k) => storage[k],
      setStorageSync: (k, v) => { storage[k] = v; }
    }
  }, { filename: 'record.js' });

  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch, cb) {
      Object.assign(this.data, patch);
      if (cb) cb();
    },
    selectComponent(id) {
      if (id === '#cat-record') {
        return {
          pause: () => paused.push('cat'),
          refresh: (t) => refreshed.push(`cat:${t}`)
        };
      }
      if (id === '#health-record') {
        return {
          refresh: (t) => refreshed.push(`health:${t}`)
        };
      }
      return null;
    }
  };

  assert.deepEqual(
    page.data.recordTabs.map(t => ({ value: t.value, dividerBefore: Boolean(t.dividerBefore) })),
    [
      { value: 'play', dividerBefore: false },
      { value: 'weight', dividerBefore: false },
      { value: 'period', dividerBefore: true },
      { value: 'checkup', dividerBefore: false }
    ]
  );

  page.onLoad({});
  assert.equal(page.data.currentTab, 'play');

  page.onShow();
  assert.equal(page.data.currentTab, 'period');
  assert.equal(mockApp.globalData.targetRecordTab, null);
  assert.deepEqual(paused, ['cat']);
  assert.deepEqual(refreshed, ['health:period']);

  page.switchTab({ detail: { value: 'weight' } });
  assert.equal(page.data.currentTab, 'weight');
  assert.equal(storage['record:lastTab'], 'weight');
  assert.deepEqual(refreshed, ['health:period', 'cat:weight']);
});

test('chat API 403 rejects with server message without redirecting to blocked page', async () => {
  let redirectedTo = null;
  let toastTitle = null;
  const mockApp = {
    _loginPromise: Promise.resolve(),
    login: () => Promise.resolve(),
    globalData: { token: 't1' }
  };
  const sandbox = {
    wx: {
      request(opts) {
        opts.success({ statusCode: 403, data: { message: '无权访问该私密会话' } });
        if (opts.complete) opts.complete();
      },
      redirectTo(opts) { redirectedTo = opts.url; },
      showToast(opts) { toastTitle = opts.title; },
      showLoading() {},
      hideLoading() {}
    },
    getApp: () => mockApp,
    console,
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    module: { exports: {} },
    exports: {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'utils', 'api.js'), 'utf8'), sandbox, { filename: 'api.js' });

  await assert.rejects(
    () => sandbox.module.exports.getChatMessages('private-session'),
    (err) => err.statusCode === 403 && err.message === '无权访问该私密会话'
  );
  assert.equal(redirectedTo, null);
  assert.equal(toastTitle, '无权访问该私密会话');
});

test('streamChatMessage extracts chunked 503 JSON error message, rejects truncated 200 without done, and scales timeout by effort', async () => {
  assert.equal(resolveStreamTimeout('medium'), 180000);
  assert.equal(resolveStreamTimeout('high'), 300000);
  assert.equal(resolveStreamTimeout('xhigh'), 600000);

  function loadStreamClient(handler) {
    const mockApp = {
      _loginPromise: Promise.resolve(),
      login: () => Promise.resolve(),
      globalData: { token: 't1' }
    };
    const sandbox = {
      wx: {
        request: handler,
        redirectTo() { throw new Error('should not redirect on chat 403'); },
        showToast() {},
        showLoading() {},
        hideLoading() {}
      },
      getApp: () => mockApp,
      console,
      setTimeout,
      clearTimeout,
      Uint8Array,
      encodeURIComponent,
      module: { exports: {} },
      exports: {}
    };
    sandbox.require = (id) => (id === './api'
      ? { BASE_URL: 'https://example.test', refreshLogin: () => Promise.resolve() }
      : require(id));
    vm.runInNewContext(fs.readFileSync(path.join(root, 'utils', 'chatStream.js'), 'utf8'), sandbox, { filename: 'chatStream.js' });
    return sandbox.module.exports.streamChatMessage;
  }

  // 1) 分块模式下 503 返回体经由 onChunkReceived 到达，res.data 为空
  let headersCb = null;
  let chunkCb = null;
  let reqOpts = null;
  const stream503 = loadStreamClient((opts) => {
    reqOpts = opts;
    return {
      onHeadersReceived(cb) { headersCb = cb; },
      onChunkReceived(cb) { chunkCb = cb; },
      abort() {}
    };
  });

  let capturedError = null;
  stream503('s1', { content: 'hi', reasoningEffort: 'xhigh' }, {
    onError: (err) => { capturedError = err; }
  });
  await Promise.resolve();
  assert.equal(reqOpts.timeout, 600000);
  headersCb({ statusCode: 503 });
  const errBuf = Buffer.from(JSON.stringify({ message: 'AI 助手暂未配置完成，请稍后再试' }), 'utf8');
  chunkCb({ data: errBuf.buffer.slice(errBuf.byteOffset, errBuf.byteOffset + errBuf.byteLength) });
  reqOpts.success({ statusCode: 503, data: '' });
  assert.equal(capturedError?.statusCode, 503);
  assert.equal(capturedError?.message, 'AI 助手暂未配置完成，请稍后再试');

  // 2) 200 结束但未收到 done 事件应按中断报错，不误调 onDone
  let doneCalled = false;
  let truncatedErr = null;
  let chunkCb2 = null;
  let reqOpts2 = null;
  const streamTruncated = loadStreamClient((opts) => {
    reqOpts2 = opts;
    return {
      onHeadersReceived() {},
      onChunkReceived(cb) { chunkCb2 = cb; },
      abort() {}
    };
  });
  streamTruncated('s1', { content: 'hi', reasoningEffort: 'high' }, {
    onDone: () => { doneCalled = true; },
    onError: (err) => { truncatedErr = err; }
  });
  await Promise.resolve();
  const partialBuf = Buffer.from('event: delta\ndata: {"content":"半截内容"}\n\n', 'utf8');
  chunkCb2({ data: partialBuf.buffer.slice(partialBuf.byteOffset, partialBuf.byteOffset + partialBuf.byteLength) });
  reqOpts2.success({ statusCode: 200, data: '' });
  assert.equal(doneCalled, false);
  assert.ok(truncatedErr && truncatedErr.message.includes('中断'));
});

test('parseMarkdown supports tables, h4-h6 headings, italic, and links', () => {
  const md = [
    '#### 小节标题',
    '看这个 *斜体* 和 [GitHub](https://github.com) 链接。',
    '| 猫猫 | 体重 |',
    '| --- | --- |',
    '| **豌豆黄** | 9.6 斤 |',
    '| 小立夏 | 8.4 斤 |'
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].level, 4);
  assert.ok(blocks[1].spans.some(s => s.type === 'italic' && s.text === '斜体'));
  assert.ok(blocks[1].spans.some(s => s.type === 'link' && s.text === 'GitHub' && s.url === 'https://github.com'));
  assert.equal(blocks[2].type, 'table');
  assert.equal(blocks[2].headers.length, 2);
  assert.equal(blocks[2].rows.length, 2);
  assert.equal(blocks[2].rows[0][0][0].type, 'bold');
  assert.equal(blocks[2].rows[0][0][0].text, '豌豆黄');
});
