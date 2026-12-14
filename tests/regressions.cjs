// Run on the build host: node --test tests/regressions.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { EventEmitter } = require('node:events');

function load(file, mocks = {}, globals = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, require: (name) => name in mocks ? mocks[name] : require(name),
    console, setTimeout, clearTimeout, setInterval, clearInterval, ...globals,
  }, { filename: file });
  return exports;
}

function webSocketHarness() {
  const sockets = [], timers = new Map();
  let nextTimer = 0;
  class Socket {
    static OPEN = 1;
    readyState = 0;
    sent = [];
    constructor() { sockets.push(this); }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen(); }
    drop() { this.readyState = 3; this.onclose(); }
  }
  const { wsc } = load('web/src/ws.ts', {}, {
    WebSocket: Socket, location: { protocol: 'https:', host: 'console.test' },
    setTimeout: (fn) => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: (id) => timers.delete(id),
  });
  return { wsc, sockets, timers };
}

test('logout cancels reconnect and drops queued messages', () => {
  const { wsc, sockets, timers } = webSocketHarness();
  wsc.connect(); sockets[0].open(); sockets[0].drop();
  const staleRetry = [...timers.values()][0];
  wsc.send({ type: 'chat.send', text: 'old account' });
  wsc.disconnect();
  assert.equal(timers.size, 0);
  staleRetry();
  assert.equal(sockets.length, 1);
  wsc.connect(); sockets[1].open();
  assert.equal(sockets[1].sent.length, 0);
});

test('events from a replaced web socket cannot close or update its replacement', () => {
  const { wsc, sockets, timers } = webSocketHarness();
  const events = []; wsc.on((event) => events.push(event));
  wsc.connect(); const old = sockets[0]; old.open();
  wsc.disconnect(); wsc.connect(); sockets[1].open();
  const count = events.length;
  old.onmessage({ data: '{"type":"chat.closed"}' }); old.onclose();
  assert.equal(events.length, count);
  assert.equal(timers.size, 0);
  wsc.send({ type: 'sync' });
  assert.equal(sockets[1].sent[0].type, 'sync');
});

function engineHarness() {
  const queries = [], timers = [], events = [], starts = [], rows = [];
  const config = { chatDefaults: { model: 'claude-opus-5-5', permissionMode: 'default', effort: '' },
    chatUseNativeCli: false, claudeBin: '/fake/claude' };
  const { ChatEngine } = load('server/src/chat/engine.ts', {
    '@anthropic-ai/claude-agent-sdk': { query: ({ prompt, options }) => {
      let finish, fail;
      const q = {
        options, prompt, close() {}, async setModel() {}, async setPermissionMode() {},
        [Symbol.asyncIterator]() { return this; },
        next: () => new Promise((resolve, reject) => { finish = resolve; fail = reject; }),
        finish: () => finish({ done: true }), fail: (message = 'process ended') => fail(new Error(message)),
      };
      queries.push(q); return q;
    } },
    '../config.js': { config, EFFORT_LEVELS: ['low', 'medium', 'high', 'xhigh', 'max'] },
    '../lib/locks.js': { acquire() {}, release() {} },
    '../db.js': {
      chatStarted: (...args) => starts.push(args), recordEvent: () => 1,
      recordUserMessage: (_id, text) => rows.push({ type: 'user_message', payload: JSON.stringify({ text }) }),
    },
    './history.js': load('server/src/chat/history.ts', { '../db.js': { chatTranscriptRows: () => rows } }),
  }, {
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    setInterval: () => 1, clearInterval() {}, console: { error() {} },
  });
  return { engine: new ChatEngine(), queries, timers, events, starts, rows, emit: (e) => events.push(e) };
}
const settle = () => new Promise(setImmediate);

test('new chats use Opus 5.5 and explicit opt-outs remain empty', () => {
  const h = engineHarness();
  h.engine.start({ chatId: 'a', cwd: process.cwd() }, h.emit);
  assert.equal(h.queries[0].options.model, 'claude-opus-5-5');
  h.engine.start({ chatId: 'b', cwd: process.cwd(), model: '' }, h.emit);
  assert.equal(h.queries[1].options.model, undefined);
  h.engine.closeAll();
});

test('old process completion cannot remove a replacement after an effort change', async () => {
  const h = engineHarness();
  h.engine.start({ chatId: 'a', cwd: process.cwd() }, h.emit);
  assert.equal(h.engine.setEffort('a', 'high'), 'restarted');
  const replacement = h.engine.get('a');
  h.queries[0].finish(); await settle();
  assert.equal(h.engine.get('a'), replacement);
  assert.equal(h.events.filter((e) => e.type === 'chat.closed').length, 1);
  h.engine.closeAll();
});

test('auto-revive preserves changed model and permission mode', async () => {
  const h = engineHarness();
  h.engine.start({ chatId: 'a', cwd: process.cwd() }, h.emit);
  await h.engine.setModel('a', 'sonnet');
  await h.engine.setPermissionMode('a', 'plan');
  assert.equal(h.engine.list()[0].settings.model, 'sonnet');
  h.queries[0].fail(); await settle();
  h.timers.find((t) => t.ms === 400).fn();
  assert.equal(h.queries[1].options.model, 'sonnet');
  assert.equal(h.queries[1].options.permissionMode, 'plan');
  h.engine.closeAll();
});

test('closing or deleting a crashed chat cancels pending auto-revive', async () => {
  for (const action of ['close', 'forget']) {
    const h = engineHarness();
    h.engine.start({ chatId: 'a', cwd: process.cwd() }, h.emit);
    h.queries[0].fail(); await settle();
    h.engine[action]('a');
    h.timers.find((t) => t.ms === 400).fn();
    assert.equal(h.queries.length, 1);
  }
});

test('WebSocket self-heal preserves explicitly cleared model and permissions', async () => {
  let handler, started;
  const session = { send() {} };
  const engine = { maybe: () => started ? session : undefined,
    lastParams: () => ({ model: 'old-model', permissionMode: 'plan' }),
    start: (params) => { started = params; } };
  const { registerWs } = load('server/src/ws.ts', {
    './chat/engine.js': { chatEngine: engine }, './pty/manager.js': { ptyManager: {} },
    './auth.js': { isAuthed: () => true }, './fileview.js': {}, './db.js': {}, './chat/fallback.js': {},
  });
  registerWs({ get: (_path, _opts, fn) => { handler = fn; } });
  const socket = new EventEmitter(); socket.OPEN = socket.readyState = 1;
  socket.send = () => {};
  handler(socket, {});
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'chat.send', chatId: 'a', cwd: '/tmp',
    text: 'hello', model: '', permissionMode: '', effort: '' })));
  assert.equal(started.model, ''); assert.equal(started.permissionMode, ''); assert.equal(started.effort, '');
});

test('a stale resume id restarts fresh with the stored history and answers the lost message', async () => {
  const h = engineHarness();
  const said = (text) => ({ type: 'user_message', payload: JSON.stringify({ text }) });
  const answered = (text) => ({ type: 'sdk.assistant',
    payload: JSON.stringify({ event: { type: 'assistant', message: { content: [{ type: 'text', text }] } } }) });
  h.rows.push(said('what is a pod'), answered('the smallest deployable unit'));
  h.engine.start({ chatId: 'a', cwd: process.cwd(), resume: 'gone' }, h.emit);
  h.engine.get('a').send('and a deployment?');
  h.queries[0].fail('Claude Code process exited with code 1 No conversation found with session ID: gone');
  await settle();
  h.timers.find((t) => t.ms === 400).fn();
  assert.equal(h.queries[1].options.resume, undefined);
  assert.ok(h.events.some((e) => e.type === 'chat.resent'));
  const input = h.queries[1].prompt[Symbol.asyncIterator]();
  const first = (await input.next()).value.message.content[0].text;
  assert.match(first, /<earlier_conversation>\nUser: what is a pod\n\nAssistant: the smallest deployable unit\n<\/earlier_conversation>/);
  assert.ok(first.endsWith('and a deployment?'));
  // the preamble is one-shot: the next message goes as typed
  h.engine.get('a').send('thanks');
  assert.equal((await input.next()).value.message.content[0].text, 'thanks');
  h.engine.closeAll();
});

test('a stale resume with nothing waiting restores context on the next message, once', async () => {
  const h = engineHarness();
  h.rows.push({ type: 'user_message', payload: JSON.stringify({ text: 'first question' }) },
    { type: 'sdk.assistant', payload: JSON.stringify({ event: { type: 'assistant', message: { content: [{ type: 'text', text: 'first answer' }] } } }) });
  h.engine.start({ chatId: 'a', cwd: process.cwd(), resume: 'gone' }, h.emit);
  h.queries[0].fail('No conversation found with session ID: gone'); await settle();
  h.timers.find((t) => t.ms === 400).fn();
  assert.ok(!h.events.some((e) => e.type === 'chat.resent'));
  h.engine.get('a').send('follow up');
  const input = h.queries[1].prompt[Symbol.asyncIterator]();
  const first = (await input.next()).value.message.content[0].text;
  assert.ok(first.includes('Assistant: first answer') && first.endsWith('follow up'));
  h.engine.closeAll();
});

test('a transcript imports as replayable events, without sidechains, signatures or image bytes', async () => {
  const os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-import-'));
  fs.mkdirSync(path.join(dir, 'projects', '-p'), { recursive: true });
  const lines = [
    { type: 'user', uuid: 'u1', message: { content: 'hello there' } },
    { type: 'assistant', uuid: 'a1', message: { id: 'm1', model: 'opus', content: [{ type: 'thinking', thinking: 'hm', signature: 'x'.repeat(50) }] } },
    { type: 'assistant', uuid: 'a2', message: { id: 'm1', model: 'opus', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] } },
    { type: 'user', uuid: 'u2', message: { content: [{ type: 'tool_result', tool_use_id: 't1',
      content: [{ type: 'image', source: { data: 'A'.repeat(5000) } }, { type: 'text', text: 'ok' }] }] } },
    { type: 'assistant', uuid: 'a3', isSidechain: true, message: { id: 'm2', content: [{ type: 'text', text: 'subagent' }] } },
    { type: 'user', uuid: 'u3', isMeta: true, message: { content: 'meta note' } },
    { type: 'summary', summary: 'ignored' },
  ];
  fs.writeFileSync(path.join(dir, 'projects', '-p', 's1.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n');
  fs.writeFileSync(path.join(dir, 'projects', '-p', 'empty.jsonl'), '');
  // the console's own one-shot AI runs live under its state folder's project id: never a project
  const own = '/state/claude-console'.replace(/[^a-zA-Z0-9]/g, '-');
  fs.mkdirSync(path.join(dir, 'projects', own));
  fs.writeFileSync(path.join(dir, 'projects', own, 'run.jsonl'), JSON.stringify(lines[0]) + '\n');
  const store = load('server/src/sessions/store.ts', { '../config.js': { config: { claudeDir: dir, claudeJson: path.join(dir, 'none.json'), confDir: '/state/claude-console' } } });
  assert.equal((await store.listProjects()).map((p) => p.id).join(), '-p');
  assert.equal(await store.transcriptOnDisk('/p', 's1'), true);
  assert.equal(await store.transcriptOnDisk('/p', 'empty'), false);
  assert.equal(await store.transcriptOnDisk('/p', 'never-existed'), false);
  const events = await store.transcriptAsEvents('-p', 's1', 'c1-0');
  assert.equal(events.map((e) => e.type).join(), 'user_message,sdk.assistant,sdk.assistant,sdk.user,sdk.user');
  assert.equal(events[0].msg.text, 'hello there');
  assert.equal(events[1].msg.event.message.content[0].signature, undefined);
  assert.equal(events[1].msg.event.message.id, 'm1');
  assert.ok(!JSON.stringify(events).includes('AAAAAAAA'));
  assert.equal(events[3].msg.event.message.content[0].content[0].text, '[image]');
  assert.ok(events.every((e) => e.msg.chatId === 'c1-0'));
  await assert.rejects(store.transcriptAsEvents('-p', 'missing', 'c1-0'));
  // a transcript that never got a message is not offered for resume
  assert.equal((await store.listSessions('-p')).map((s) => s.id).join(), 's1');
  assert.equal((await store.listProjects())[0].sessionCount, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
