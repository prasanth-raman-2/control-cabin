// PTY smoke test: open a shell pty over WS, run a command, expect its output back.
import WebSocket from 'ws';

const BASE = process.env.CONSOLE_URL ?? 'http://127.0.0.1:8877';
const login = await fetch(`${BASE}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: process.argv[2] }),
});
const cookie = login.headers.get('set-cookie').split(';')[0];
const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/ws`, { headers: { cookie } });
let out = '';

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'pty.open', ptyId: 'p1', mode: 'shell', cols: 80, rows: 24 }));
  setTimeout(() => {
    ws.send(JSON.stringify({ type: 'pty.input', ptyId: 'p1', data: Buffer.from('echo PTY-$((20+22))\r').toString('base64') }));
  }, 800);
  setTimeout(() => {
    console.log(out.includes('PTY-42') ? 'PTY OK' : 'PTY FAILED. output was:\n' + out.slice(-500));
    process.exit(out.includes('PTY-42') ? 0 : 1);
  }, 3500);
});

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'pty.data') out += Buffer.from(m.data, 'base64').toString('utf8');
  if (m.type === 'error') console.error('ERR', m);
});
