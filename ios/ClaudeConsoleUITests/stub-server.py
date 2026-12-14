"""Stand-in for the console server: enough of /api and /api/ws to exercise the
transcript view without credentials. Seeds a long history whose last reply is
markdown-heavy, so block rendering and open-at-newest can both be seen."""
import base64, hashlib, json, secrets, socket, struct, threading, time

HOST, PORT = "127.0.0.1", 8899
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
CHAT = "stub1"
TOKENS = set()
EVENTS = []

MARKDOWN = """# Deployment review

The socket path is sound, but there are **three** things worth changing before
this ships. See `/home/dev/big` for the broadcast loop.

## What I changed

- Replay cursor is now a hard guard, so a reconnect cannot duplicate events
- Terminal scrollback raised from 500 to 10,000 lines
- `contentMode = .redraw`, without which the emulator never repainted

1. Verify the cursor against a live socket
2. Re-run the migration
3. Ship it

> A suspended app's socket dies without telling anyone.

| Area | Before | After |
| --- | --- | --- |
| Scrollback | 500 | 10,000 |
| Replay | duplicated | guarded |
| iPad terminal | 35 cols | 81 cols |

---

### The one-line fix

```swift
EmulatorView(session: session, model: terminal)
    .id(session.id)
```

That is the whole change — identity is what was missing."""

def record(ev):
    ev = dict(ev); ev["id"] = len(EVENTS) + 1; EVENTS.append(ev); return ev

def seed():
    for i in range(1, 31):
        record({"type": "chat.user_message", "chatId": CHAT, "text": f"question {i} of 30"})
        record({"type": "chat.event", "chatId": CHAT, "event": {"type": "assistant", "message": {
            "id": f"h{i}", "content": [{"type": "text",
            "text": f"Answer {i} of 30 — an older reply, well above the fold."}]}}})
    record({"type": "chat.event", "chatId": CHAT, "event": {"type": "assistant", "message": {
        "id": "hmd", "content": [{"type": "text", "text": MARKDOWN}]}}})
    record({"type": "chat.event", "chatId": CHAT, "event": {"type": "assistant", "message": {
        "id": "htool", "content": [{"type": "tool_use", "id": "tu1", "name": "Read",
        "input": {"file_path": "/home/dev/big"}}]}}})
    record({"type": "chat.event", "chatId": CHAT, "event": {"type": "user", "message": {
        "content": [{"type": "tool_result", "tool_use_id": "tu1", "content": "200 entries"}]}}})

def cookie_of(h):
    for part in h.get("cookie", "").split(";"):
        if part.strip().startswith("cc_session="):
            return part.strip()[len("cc_session="):]
    return None

def http(conn, code, obj, extra=b""):
    body = json.dumps(obj).encode()
    conn.sendall(b"HTTP/1.1 %d X\r\nContent-Type: application/json\r\n" % code + extra +
                 b"Content-Length: %d\r\nConnection: close\r\n\r\n" % len(body) + body)

sockets = []

def handle(conn):
  try:
    req = b""
    while b"\r\n\r\n" not in req:
        chunk = conn.recv(4096)
        if not chunk: return
        req += chunk
    head = req.decode(errors="replace")
    line = head.split("\r\n")[0]
    path = line.split(" ")[1] if " " in line else "/"
    h = {}
    for row in head.split("\r\n")[1:]:
        if ": " in row:
            k, v = row.split(": ", 1); h[k.lower()] = v
    base = path.split("?")[0]
    print(f"[stub] {line}", flush=True)

    if "sec-websocket-key" in h:
        if cookie_of(h) not in TOKENS:
            conn.sendall(b"HTTP/1.1 401 X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            print("[stub] ws REFUSED 401", flush=True); conn.close(); return
        acc = base64.b64encode(hashlib.sha1((h["sec-websocket-key"] + GUID).encode()).digest()).decode()
        conn.sendall(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
                      f"Connection: Upgrade\r\nSec-WebSocket-Accept: {acc}\r\n\r\n").encode())
        sockets.append(conn); print("[stub] ws OPEN", flush=True)
        try:
            while conn.recv(1): pass
        except Exception: pass
        finally:
            if conn in sockets: sockets.remove(conn)
            conn.close()
        return

    if base == "/api/login":
        tok = secrets.token_hex(8); TOKENS.add(tok)
        http(conn, 200, {"ok": True},
             b"Set-Cookie: cc_session=%s; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax\r\n" % tok.encode())
    elif base == "/api/file":
        entries = [{"name": f"file-{i:03d}.txt", "dir": i % 10 == 0,
                    "size": 1024 * i, "mtimeMs": 1.0} for i in range(1, 201)]
        http(conn, 200, {"path": "/home/dev/big", "kind": "dir", "size": 200,
                         "mtimeMs": 1.0, "content": None, "truncated": False,
                         "entries": entries})
    elif base == "/api/me":
        c = cookie_of(h)
        ok = c in TOKENS
        print(f"[stub] /api/me cookie={str(c)[:8]!r} authed={ok} raw={h.get('cookie','')!r}", flush=True)
        http(conn, 200, {"authed": ok})
    elif cookie_of(h) not in TOKENS:
        print(f"[stub] 401 {base} cookie={str(cookie_of(h))[:8]!r}", flush=True)
        http(conn, 401, {"error": "unauthorized"})
    elif base == "/api/file":
        # a folder with far more entries than fit on a phone screen
        entries = [{"name": f"file-{i:03d}.txt", "dir": i % 10 == 0,
                    "size": 1024 * i, "mtimeMs": 1.0} for i in range(1, 201)]
        http(conn, 200, {"path": "/home/dev/big", "kind": "dir", "size": 200,
                         "mtimeMs": 1.0, "content": None, "truncated": False,
                         "entries": entries})
    elif base == "/api/status":
        http(conn, 200, {"home": "/home/dev", "fileRoots": ["/home/dev", "/tmp"]})
    elif base == "/api/chats":
        http(conn, 200, [{"chat_id": CHAT, "cwd": "/home/dev/src/console",
                          "title": "Deployment review", "status": "idle",
                          "updated_at": int(time.time() * 1000), "pinned": 0,
                          "cost_usd": 0.42, "session_id": "s1", "auto_title": 1}])
    elif base.startswith("/api/chats/") and base.endswith("/events"):
        after = int(path.split("after=")[1].split("&")[0]) if "after=" in path else 0
        rows = [e for e in EVENTS if e["id"] > after]
        print(f"[stub] events after={after} -> {len(rows)}", flush=True)
        http(conn, 200, rows)
    else:
        http(conn, 200, [])
    conn.close()
  except Exception as e:
    print(f"[stub] ERROR {e!r}", flush=True)
    try: conn.close()
    except Exception: pass

seed()
srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind((HOST, PORT)); srv.listen(16)
print(f"[stub] listening, {len(EVENTS)} events seeded", flush=True)
while True:
    c, _ = srv.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
