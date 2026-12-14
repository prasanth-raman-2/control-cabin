import type { FastifyInstance } from 'fastify';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { isAuthed, isAuthedRaw, isSameOrigin, SESSION_COOKIE } from '../auth.js';
import { safePath } from '../fileview.js';
import { config } from '../config.js';
import { vscode } from './manager.js';
import { openInWindow, queueOpen, windowCount } from './bridge.js';

/**
 * The Code tab: VS Code's own `serve-web` behind the console. Everything under /_vscode is
 * passed to it on its loopback port — HTTP here, WebSocket upgrades in installCodeUpgrade —
 * only for a logged-in console session, with VS Code's connection token added as its
 * `vscode-tkn` cookie on the way through, so the browser never holds the token and VS Code
 * is never reachable except through the console. Same origin is not optional: VS Code
 * sends `frame-ancestors 'self'`, so the tab's iframe only works from the console's address.
 */

/** Forwarded headers: the console's own session cookie stays here; VS Code's token goes in. */
function upstreamHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  // the request's own vscode-tkn goes too: a stale copy next to the current one would be ambiguous
  const kept = String(headers.cookie ?? '')
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith('vscode-tkn='));
  return { ...headers, host: `127.0.0.1:${vscode.port}`, cookie: [...kept, `vscode-tkn=${vscode.token}`].join('; ') };
}

/** The browser's own `vscode-tkn` cookie (what the editor page will authenticate with). */
function browserToken(cookie: string | undefined): string | null {
  for (const part of String(cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === 'vscode-tkn') return part.slice(at + 1).trim();
  }
  return null;
}

function proxyHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
  vscode.touch();
  const up = http.request(
    { host: '127.0.0.1', port: vscode.port, method: req.method, path: req.url, headers: upstreamHeaders(req.headers) },
    (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    },
  );
  up.on('error', (e) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`VS Code is not answering: ${e.message}`);
  });
  req.pipe(up);
}

/** Route WebSocket upgrades under /code to VS Code; every other upgrade (the console's own
 *  /api/ws) still goes to the listeners that were there — @fastify/websocket's. Call after ready. */
export function installCodeUpgrade(server: http.Server): void {
  const others = server.listeners('upgrade') as ((req: http.IncomingMessage, socket: Duplex, head: Buffer) => void)[];
  server.removeAllListeners('upgrade');
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!req.url || !(req.url === '/_vscode' || req.url.startsWith('/_vscode/'))) {
      for (const l of others) l.call(server, req, socket, head);
      return;
    }
    if (!isSameOrigin(req.headers)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n');
      return;
    }
    if (!isAuthedRaw(req.headers.cookie) || !vscode.port) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n');
      return;
    }
    const up = net.connect(vscode.port, '127.0.0.1', () => {
      const headers = upstreamHeaders(req.headers);
      const lines = Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${k}: ${x}`) : v == null ? [] : [`${k}: ${v}`]));
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    vscode.socketOpened();
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      vscode.socketClosed();
      up.destroy();
      socket.destroy();
    };
    up.on('error', done);
    up.on('close', done);
    socket.on('error', done);
    socket.on('close', done);
  });
}

export async function registerVSCodeRoutes(app: FastifyInstance, broadcast: (msg: Record<string, unknown>) => void): Promise<void> {
  // "Ask Claude about this" in VS Code → every open console tab puts it in the composer
  vscode.setSelectionHandler((s) => broadcast({ type: 'vscode.selection', ...s }));

  app.get('/api/vscode/status', async () => ({
    enabled: config.vscode.enabled,
    available: vscode.available,
    phase: vscode.phase,
    windows: windowCount(),
    error: vscode.lastError,
  }));

  app.post('/api/vscode/start', async (_req, reply) => {
    try {
      await vscode.ensureRunning();
      return { ok: true };
    } catch (e) {
      return reply.code(503).send({ error: String((e as Error)?.message ?? e) });
    }
  });

  // Open a file in VS Code. `opened: false` means no window has its folder open yet: the
  // client opens the Code tab on `folder`, and the open is delivered when that window registers.
  app.post('/api/vscode/open', async (req, reply) => {
    const body = (req.body ?? {}) as { path?: unknown; line?: unknown; folder?: unknown };
    let file: string;
    try {
      file = await safePath(String(body.path ?? ''));
      await vscode.ensureRunning();
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error)?.message ?? e) });
    }
    const line = Number(body.line) > 0 ? Math.floor(Number(body.line)) : undefined;
    if (await openInWindow(file, line)) return { opened: true };
    queueOpen(file, line);
    return { opened: false, folder: typeof body.folder === 'string' && body.folder ? body.folder : path.dirname(file) };
  });

  // HTTP under /_vscode: hijacked in onRequest, before Fastify parses (and consumes) a body.
  await app.register(async (scope) => {
    scope.addHook('onRequest', async (req, reply) => {
      if (!isAuthed(req)) {
        // a page load goes to the login; anything else just fails
        if (req.method === 'GET' && String(req.headers.accept ?? '').includes('text/html')) return reply.redirect('/');
        return reply.code(401).send({ error: 'unauthorized' });
      }
      try {
        await vscode.ensureRunning();
      } catch (e) {
        return reply.code(503).type('text/plain').send(`VS Code could not start: ${(e as Error)?.message ?? e}`);
      }
      // The editor page reads VS Code's token from its own `vscode-tkn` cookie. If the
      // browser's copy is missing or stale, take this one page load through VS Code's own
      // sign-in redirect (`?tkn=` → it sets the cookie, then redirects to the clean URL).
      const url = new URL(req.url, 'http://x');
      const isPage = req.method === 'GET' && (url.pathname === '/_vscode' || url.pathname === '/_vscode/') && !url.searchParams.has('tkn');
      if (isPage && browserToken(req.headers.cookie) !== vscode.token) {
        url.searchParams.set('tkn', vscode.token);
        return reply.redirect(`${url.pathname}${url.search}`);
      }
      reply.hijack();
      proxyHttp(req.raw, reply.raw);
    });
    // not /code: that is the console's own Code tab route
    scope.all('/_vscode', async () => undefined);
    scope.all('/_vscode/*', async () => undefined);
  });
}
