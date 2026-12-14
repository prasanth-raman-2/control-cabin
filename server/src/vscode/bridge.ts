import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * The console's half of the companion extension (vscode-ext/claude-console-bridge).
 * Each VS Code window registers its own unix socket here; the console opens a file in
 * the window whose folder holds it (the most recently focused one), and a window sends
 * "Ask Claude about this" selections back. Everything lives in one 0700 folder, so the
 * filesystem is the access control — no port, no token.
 */
interface Win {
  sock: string;
  folders: string[];
  focusedAt: number;
}

export interface Selection {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  language?: string;
}

const windows = new Map<string, Win>();
/** opens asked for before a window on that folder existed (the Code tab is loading it) */
let pending: { file: string; line?: number; at: number }[] = [];
let server: http.Server | null = null;
let onSelection: (s: Selection) => void = () => {};

const within = (file: string, dir: string) => file === dir || file.startsWith(dir.endsWith('/') ? dir : dir + '/');

function send(win: Win, route: string, body: unknown): Promise<boolean> {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(
      { socketPath: win.sock, path: route, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode === 200));
      },
    );
    req.on('error', () => {
      windows.delete(win.sock); // a window that went away without saying so
      resolve(false);
    });
    req.setTimeout(8000, () => req.destroy());
    req.end(data);
  });
}

/** Open `file` at `line` in the best window. False when no open window holds that file's folder. */
export async function openInWindow(file: string, line?: number): Promise<boolean> {
  const candidates = [...windows.values()].filter((w) => w.folders.some((f) => within(file, f))).sort((a, b) => b.focusedAt - a.focusedAt);
  for (const w of candidates) if (await send(w, '/open', { path: file, line })) return true;
  return false;
}

/** Remember an open for a window that is still loading; served when it registers (60 s). */
export function queueOpen(file: string, line?: number): void {
  pending = [...pending.filter((p) => Date.now() - p.at < 60_000 && p.file !== file), { file, line, at: Date.now() }];
}

export function windowCount(): number {
  return windows.size;
}

function readJson(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 100_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

export async function startBridge(dir: string, selectionHandler: (s: Selection) => void): Promise<void> {
  onSelection = selectionHandler;
  if (server) return;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
  const sockPath = path.join(dir, 'console.sock');
  await fs.rm(sockPath, { force: true });
  server = http.createServer(async (req, res) => {
    const body = await readJson(req);
    const sock = typeof body.sock === 'string' && path.dirname(body.sock) === dir ? body.sock : null;
    switch (req.url) {
      case '/register': {
        if (!sock) break;
        const folders = Array.isArray(body.folders) ? body.folders.filter((f: unknown): f is string => typeof f === 'string') : [];
        windows.set(sock, { sock, folders, focusedAt: body.focused ? Date.now() : windows.get(sock)?.focusedAt ?? 0 });
        // a window that just opened may be the one an earlier "Open in VS Code" was waiting for
        const win = windows.get(sock)!;
        const due = pending.filter((p) => Date.now() - p.at < 60_000 && folders.some((f: string) => within(p.file, f)));
        pending = pending.filter((p) => !due.includes(p));
        for (const p of due) void send(win, '/open', { path: p.file, line: p.line });
        res.writeHead(200).end('{}');
        return;
      }
      case '/focus': {
        const w = sock ? windows.get(sock) : undefined;
        if (w) w.focusedAt = Date.now();
        res.writeHead(200).end('{}');
        return;
      }
      case '/unregister':
        if (sock) windows.delete(sock);
        res.writeHead(200).end('{}');
        return;
      case '/selection':
        if (typeof body.path === 'string') {
          onSelection({
            path: body.path,
            startLine: Number(body.startLine) || 1,
            endLine: Number(body.endLine) || Number(body.startLine) || 1,
            text: String(body.text ?? '').slice(0, 20_000),
            language: typeof body.language === 'string' ? body.language : undefined,
          });
          res.writeHead(200).end('{}');
          return;
        }
        break;
    }
    res.writeHead(400).end('{}');
  });
  await new Promise<void>((resolve, reject) => server!.listen(sockPath, () => resolve()).on('error', reject));
  await fs.chmod(sockPath, 0o600);
}

export function forgetWindows(): void {
  windows.clear();
}
