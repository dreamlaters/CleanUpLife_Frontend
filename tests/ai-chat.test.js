const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const { createUtf8Decoder, createSseParser } = require(path.join(root, 'utils', 'chatStream.js'));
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

test('streamChatMessage sends reasoningEffort with enableChunked, streams chunks, and supports abort', async () => {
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
    { content: '你好', reasoningEffort: 'xhigh' },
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
  assert.deepEqual(capturedReq.data, { content: '你好', reasoningEffort: 'xhigh' });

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
