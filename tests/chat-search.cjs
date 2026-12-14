const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function line(type, content, extras = {}) {
  return JSON.stringify({ type, cwd: '/work/demo', message: { content }, ...extras }) + '\n';
}
async function ready(index, q) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = index.search(q);
    if (!result.indexing) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('search index did not finish');
}

test('indexes Claude conversations, skips tool and sidechain text, and follows appends', async () => {
  const { ChatSearchIndex } = await import('../server/dist/sessions/search.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-search-test-'));
  const root = path.join(tmp, 'projects');
  const dir = path.join(root, '-work-demo');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'first-session.jsonl');
  fs.writeFileSync(file,
    line('user', 'How does the violet telescope work?') +
    line('assistant', [{ type: 'text', text: 'The violet telescope uses mirrors.' },
      { type: 'thinking', thinking: 'private-thought-token' },
      { type: 'tool_use', name: 'Read', input: { file_path: '/secret' } }]) +
    line('assistant', [{ type: 'text', text: 'sidechain-only-token' }], { isSidechain: true }) +
    line('user', '<local-command-stdout>synthetic-only-token</local-command-stdout>') +
    JSON.stringify({ type: 'ai-title', aiTitle: 'Telescope design' }) + '\n');
  const index = new ChatSearchIndex(root, path.join(tmp, 'index.db'));
  try {
    let result = await ready(index, 'violet telescope');
    assert.equal(result.hits.length, 1);
    assert.equal(result.hits[0].sessionId, 'first-session');
    assert.equal(result.hits[0].cwd, '/work/demo');
    assert.equal(result.hits[0].title, 'Telescope design');
    assert.equal((await ready(index, 'private-thought-token')).hits.length, 0);
    assert.equal((await ready(index, 'sidechain-only-token')).hits.length, 0);
    assert.equal((await ready(index, 'synthetic-only-token')).hits.length, 0);
    fs.appendFileSync(file, line('assistant', [{ type: 'text', text: 'A new indigo prism was added.' }]));
    index.close();
    const reopened = new ChatSearchIndex(root, path.join(tmp, 'index.db'));
    try {
      result = await ready(reopened, 'indigo prism');
      assert.equal(result.hits.length, 1);
      assert.equal(result.hits[0].role, 'assistant');
      assert.equal((await ready(reopened, 'violet telescope')).hits.length, 1);
      assert.equal(fs.statSync(path.join(tmp, 'index.db')).mode & 0o777, 0o600);
    } finally { reopened.close(); }
  } finally {
    // index is closed before the reopened handle is created.
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('finds console chats from the event store, merges them with their transcript, and skips automated runs', async () => {
  const { ChatSearchIndex } = await import('../server/dist/sessions/search.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-search-test-'));
  const root = path.join(tmp, 'projects');
  fs.mkdirSync(path.join(root, '-work-demo'), { recursive: true });
  fs.mkdirSync(path.join(root, '-state-console'), { recursive: true });
  fs.writeFileSync(path.join(root, '-work-demo', 'kept-session.jsonl'), line('user', 'Where is the copper lantern kept?'));
  fs.writeFileSync(path.join(root, '-state-console', 'news-run.jsonl'), line('user', 'automated-run-token collect the news'));
  const stored = (id, chatId, type, payload) => ({ id, chat_id: chatId, type, payload: JSON.stringify(payload) });
  const assistant = (text, extra = {}) => ({ type: 'chat.event', event: { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] }, ...extra } });
  let chats = [
    { chat_id: 'c1-1', session_id: 'gone-session', cwd: '/work/old', title: 'Old chat', updated_at: 1000 },
    { chat_id: 'c2-1', session_id: 'kept-session', cwd: '/work/demo', title: 'Lantern', updated_at: 2000 },
  ];
  const rows = [
    stored(1, 'c1-1', 'user_message', { type: 'chat.user_message', text: 'Tell me about the amber compass' }),
    stored(2, 'c1-1', 'sdk.assistant', assistant('The amber compass points home.')),
    stored(3, 'c1-1', 'sdk.assistant', assistant('subagent-only-token', { parent_tool_use_id: 'toolu_1' })),
    stored(4, 'c2-1', 'user_message', { type: 'chat.user_message', text: 'Where is the copper lantern kept?' }),
    stored(5, 'c9-9', 'user_message', { type: 'chat.user_message', text: 'orphan-row-token' }),
  ];
  const source = { rowsAfter: (after, limit) => rows.filter((r) => r.id > after).slice(0, limit), chats: () => chats };
  const index = new ChatSearchIndex(root, path.join(tmp, 'index.db'), source, ['-state-console']);
  try {
    // a chat whose transcript is gone is found from the store, and opens as that chat
    let result = await ready(index, 'amber compass');
    assert.equal(result.hits.length, 1);
    assert.equal(result.hits[0].chatId, 'c1-1');
    assert.equal(result.hits[0].cwd, '/work/old');
    assert.equal(result.hits[0].title, 'Old chat');
    // the same conversation in the store and on disk is one hit, pointed at the chat
    result = await ready(index, 'copper lantern');
    assert.equal(result.hits.length, 1);
    assert.equal(result.hits[0].chatId, 'c2-1');
    assert.equal(result.hits[0].sessionId, 'kept-session');
    assert.equal((await ready(index, 'subagent-only-token')).hits.length, 0);
    assert.equal((await ready(index, 'orphan-row-token')).hits.length, 0);
    assert.equal((await ready(index, 'automated-run-token')).hits.length, 0);
    // a deleted chat leaves the index on the next pass
    chats = chats.slice(1);
    index.refreshedAt = 0;
    assert.equal((await ready(index, 'amber compass')).hits.length, 0);
  } finally {
    index.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
