// Smoke test: login, open WS, run one chat turn, print events.
// Usage: node ws-smoke.mjs <password>   (CONSOLE_URL / CONSOLE_TEST_CWD override the defaults)
import WebSocket from 'ws';

const BASE = process.env.CONSOLE_URL ?? 'http://127.0.0.1:8877';
const CWD = process.env.CONSOLE_TEST_CWD ?? process.env.HOME;
const pw = process.argv[2];

const login = await fetch(`${BASE}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: pw }),
});
if (!login.ok) {
  console.error('LOGIN FAILED', login.status, await login.text());
  process.exit(1);
}
const cookie = login.headers.get('set-cookie').split(';')[0];
console.log('LOGIN OK');

const projects = await (await fetch(`${BASE}/api/projects`, { headers: { cookie } })).json();
console.log('PROJECTS:', projects.map((p) => `${p.id} -> ${p.path} (${p.sessionCount})`).join('\n  ') || 'none');

const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/ws`, { headers: { cookie } });
const chatId = 'smoke-' + Date.now();
let sawText = '';
let done = false;

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'chat.start', chatId, cwd: CWD, permissionMode: 'default' }));
  ws.send(JSON.stringify({ type: 'chat.send', chatId, text: 'Reply with exactly the two words: WEBCHAT OK — nothing else. Do not use any tools.' }));
});

const timeout = setTimeout(() => {
  console.error('TIMEOUT waiting for result. text so far:', sawText);
  process.exit(2);
}, 180000);

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'chat.started') console.log('SESSION:', m.sessionId, 'model:', m.init?.model);
  if (m.type === 'chat.permission_request') {
    console.log('PERMISSION REQUEST:', m.toolName, JSON.stringify(m.input).slice(0, 100), 'suggestions:', m.suggestions?.length);
    ws.send(JSON.stringify({ type: 'chat.permission', chatId, requestId: m.requestId, allow: false }));
  }
  if (m.type === 'chat.event') {
    const e = m.event;
    if (e.type === 'assistant') {
      for (const b of e.message?.content ?? []) if (b.type === 'text') sawText += b.text;
    }
    if (e.type === 'result') {
      console.log('RESULT:', e.subtype, '| cost:', e.total_cost_usd, '| turns:', e.num_turns);
      console.log('ASSISTANT TEXT:', sawText.trim());
      done = true;
      clearTimeout(timeout);
      ws.send(JSON.stringify({ type: 'chat.close', chatId }));
      setTimeout(() => process.exit(sawText.includes('WEBCHAT OK') ? 0 : 3), 500);
    }
  }
  if (m.type === 'chat.error') {
    console.error('CHAT ERROR:', m.error);
    if (!done) process.exit(4);
  }
});
ws.on('error', (e) => {
  console.error('WS ERROR', e.message);
  process.exit(5);
});
