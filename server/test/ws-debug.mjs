// Capture raw SDK events for one turn to debug rendering. Prints a compact per-event summary.
import WebSocket from 'ws';
import fs from 'node:fs';

const base = process.env.CONSOLE_URL ?? 'http://127.0.0.1:8877';
const CWD = process.env.CONSOLE_TEST_CWD ?? process.env.HOME;
const login = await fetch(`${base}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: process.argv[2] }),
});
const cookie = login.headers.get('set-cookie').split(';')[0];
const ws = new WebSocket(`${base.replace('http', 'ws')}/api/ws`, { headers: { cookie } });
const chatId = 'dbg-' + Date.now();
const out = fs.createWriteStream('/tmp/chat-events.jsonl');

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'chat.start', chatId, cwd: CWD }));
  ws.send(JSON.stringify({ type: 'chat.send', chatId, text: 'Think carefully first: what is 17*23? Answer with the number and one short sentence.' }));
});

setTimeout(() => { console.log('TIMEOUT'); process.exit(2); }, 180000);

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.chatId !== chatId) return;
  out.write(raw.toString() + '\n');
  if (m.type === 'chat.event') {
    const e = m.event;
    if (e.type === 'stream_event') {
      const ev = e.event;
      console.log('stream_event:', ev.type, ev.delta?.type ?? ev.content_block?.type ?? '');
    } else if (e.type === 'assistant') {
      console.log('ASSISTANT id=' + e.message?.id, 'blocks=[' + (e.message?.content ?? []).map((b) => b.type + (b.type === 'text' ? `(${(b.text ?? '').length}ch)` : '')).join(',') + ']');
    } else {
      console.log('event:', e.type, e.subtype ?? '');
    }
    if (e.type === 'result') { console.log('done'); setTimeout(() => process.exit(0), 300); }
  } else {
    console.log('msg:', m.type);
  }
});
