// MCP wiring test: Claude must use playwright MCP tools to browse a page. Auto-allows permissions.
import WebSocket from 'ws';

const base = process.env.CONSOLE_URL ?? 'http://127.0.0.1:8877';
const CWD = process.env.CONSOLE_TEST_CWD ?? process.env.HOME;
const login = await fetch(`${base}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: process.argv[2] }),
});
const cookie = login.headers.get('set-cookie').split(';')[0];
const ws = new WebSocket(`${base.replace('http', 'ws')}/api/ws`, { headers: { cookie } });
const chatId = 'browse-' + Date.now();
let text = '';
const tools = [];

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'chat.start', chatId, cwd: CWD }));
  ws.send(
    JSON.stringify({
      type: 'chat.send',
      chatId,
      text: 'Using the playwright MCP browser tools, navigate to https://example.com and tell me the exact text of the main heading. Then close the page.',
    }),
  );
});

setTimeout(() => {
  console.error('TIMEOUT. tools:', tools.join(','), 'text:', text.slice(0, 300));
  process.exit(2);
}, 240000);

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'chat.permission_request') {
    console.log('perm:', m.toolName, '→ allow');
    ws.send(JSON.stringify({ type: 'chat.permission', chatId, requestId: m.requestId, allow: true }));
  }
  if (m.type === 'chat.event') {
    const e = m.event;
    if (e.type === 'assistant')
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') text += b.text;
        if (b.type === 'tool_use') tools.push(b.name);
      }
    if (e.type === 'result') {
      console.log('RESULT:', e.subtype, '| tools used:', [...new Set(tools)].join(', '));
      console.log('TEXT:', text.trim().slice(0, 400));
      const usedPlaywright = tools.some((t) => t.includes('playwright'));
      const gotHeading = /example domain/i.test(text);
      console.log(usedPlaywright && gotHeading ? 'BROWSE OK' : 'BROWSE INCOMPLETE');
      ws.send(JSON.stringify({ type: 'chat.close', chatId }));
      setTimeout(() => process.exit(usedPlaywright && gotHeading ? 0 : 3), 400);
    }
  }
  if (m.type === 'chat.error') {
    console.error('CHAT ERROR:', m.error);
    process.exit(4);
  }
});
