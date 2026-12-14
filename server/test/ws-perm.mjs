// Permission-bridge test: expect a permission_request for Bash, deny it, expect Claude to acknowledge.
import WebSocket from 'ws';

const BASE = process.env.CONSOLE_URL ?? 'http://127.0.0.1:8877';
const CWD = process.env.CONSOLE_TEST_CWD ?? process.env.HOME;
const login = await fetch(`${BASE}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: process.argv[2] }),
});
const cookie = login.headers.get('set-cookie').split(';')[0];
const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/ws`, { headers: { cookie } });
const chatId = 'perm-' + Date.now();
let gotRequest = false;

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'chat.start', chatId, cwd: CWD, permissionMode: 'default' }));
  ws.send(JSON.stringify({ type: 'chat.send', chatId, text: 'Run the bash command `echo hello-from-terminal` and tell me its output.' }));
});

setTimeout(() => {
  console.error('TIMEOUT. gotRequest=', gotRequest);
  process.exit(2);
}, 180000);

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'chat.permission_request') {
    gotRequest = true;
    console.log('PERMISSION_REQUEST tool:', m.toolName, '| input:', JSON.stringify(m.input).slice(0, 120));
    console.log('SUGGESTIONS:', JSON.stringify(m.suggestions).slice(0, 300));
    ws.send(JSON.stringify({ type: 'chat.permission', chatId, requestId: m.requestId, allow: false }));
  }
  if (m.type === 'chat.event' && m.event.type === 'result') {
    console.log('RESULT:', m.event.subtype, '| permission flow worked:', gotRequest ? 'YES' : 'NO');
    ws.send(JSON.stringify({ type: 'chat.close', chatId }));
    setTimeout(() => process.exit(gotRequest ? 0 : 3), 400);
  }
  if (m.type === 'chat.error') {
    console.error('CHAT ERROR:', m.error);
    process.exit(4);
  }
});
