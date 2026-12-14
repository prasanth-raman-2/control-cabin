import chokidar from 'chokidar';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { config } from './config.js';

/** Max bytes ever inlined in a /api/file response; bigger files come back truncated. */
const MAX_INLINE = 2 * 1024 * 1024;
const BACKUP_KEEP = 3;
/** Per-socket watcher cap — the path list comes from the client, so it needs a ceiling. */
const MAX_WATCHERS_PER_SOCKET = 64;

/** Anything matching these never leaves the box, even though it lives under $HOME. */
const DENY_SUBSTRINGS = ['.credentials.json', '/sessions/', '/daemon/', '/ide/', 'web-sessions.json', 'console.db'];

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi']);
const CSV_EXTS = new Set(['csv', 'tsv']);

const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'dart', 'scala', 'lua', 'pl', 'r', 'jl',
  'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'ex', 'exs', 'erl', 'hs', 'clj',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'graphql', 'gql', 'proto',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'xml', 'gradle',
]);

const CODE_BASENAMES = new Set(['Dockerfile', 'Makefile', 'Justfile', '.gitignore', '.env']);

const MIME_BY_EXT: Record<string, string | undefined> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  html: 'text/html',
  htm: 'text/html',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json',
};

export type FileKind =
  | 'markdown'
  | 'code'
  | 'image'
  | 'text'
  | 'binary'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'html'
  | 'csv'
  | 'dir';

export interface DirEntry {
  name: string;
  dir: boolean;
  size: number;
  mtimeMs: number;
}

export interface FileView {
  path: string;
  kind: FileKind;
  size: number;
  mtimeMs: number;
  content: string | null;
  truncated: boolean;
  /** present only for kind 'dir' — the explorer listing, dirs first */
  entries?: DirEntry[];
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function errCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException | undefined)?.code;
}

/** realpath, tolerating a not-yet-existing leaf (its parent must exist and resolve). */
async function realpathAllowingMissingLeaf(abs: string): Promise<string> {
  try {
    return await fs.realpath(abs);
  } catch (e: unknown) {
    if (errCode(e) !== 'ENOENT') throw e;
    const dir = await fs.realpath(path.dirname(abs));
    return path.join(dir, path.basename(abs));
  }
}

/** The allowed roots with their own symlinks resolved, so containment compares like
 *  with like (on macOS /tmp is a symlink to /private/tmp; $HOME can be one too). */
let realRoots: string[] | null = null;
export async function fileRoots(): Promise<string[]> {
  if (realRoots === null) {
    realRoots = await Promise.all(config.fileRoots.map((r) => fs.realpath(r).catch(() => r)));
  }
  return realRoots;
}

/** True when `abs` is one of the roots, or lives inside one. */
function within(abs: string, roots: string[]): boolean {
  return roots.some((r) => abs === r || abs.startsWith(r + path.sep));
}

/** A secret/state file no route may read, write or delete — check the lexical path AND the resolved one. */
export function denied(p: string): boolean {
  return DENY_SUBSTRINGS.some((d) => p.includes(d)) || p === config.envFile;
}

/**
 * The one gate for every file-view operation: symlinks resolved, inside one of the
 * configured roots ($HOME plus `[paths] extra_file_roots`, /tmp by default), and
 * never a secret/state file of the console itself.
 *
 * Resolving before the containment check is what makes the extra roots safe: a
 * symlink planted in world-writable /tmp resolves to its target, and a target
 * outside every root is refused like any other outside path.
 */
export async function safePath(p: string): Promise<string> {
  if (typeof p !== 'string' || p.trim() === '') throw new Error('path required');
  const expanded = p === '~' ? config.home : p.startsWith('~/') ? path.join(config.home, p.slice(2)) : p;
  const requested = path.resolve(expanded);
  const abs = await realpathAllowingMissingLeaf(requested);
  const roots = await fileRoots();
  if (!within(abs, roots)) throw new Error(`path outside the allowed roots (${roots.join(', ')}): ${abs}`);
  // both spellings are checked: a symlink must not launder a denied target
  if (denied(abs) || denied(requested)) throw new Error(`refusing to touch ${abs}`);
  return abs;
}

function extOf(abs: string): string {
  return path.extname(abs).slice(1).toLowerCase();
}

/** utf8 check that tolerates a multi-byte char sliced by the 2 MB cut (stream mode holds it back). */
function decodeUtf8(buf: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: true });
  } catch {
    return null;
  }
}

async function readHead(abs: string, len: number): Promise<Buffer> {
  if (len <= 0) return Buffer.alloc(0);
  const fh = await fs.open(abs, 'r');
  try {
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, 0);
    return bytesRead === len ? buf : buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export async function readFileView(abs: string): Promise<FileView> {
  const st = await fs.stat(abs);
  if (st.isDirectory()) {
    // explorer view: direct children only, dirs first, capped
    const names = await fs.readdir(abs, { withFileTypes: true });
    const capped = names.slice(0, 500);
    const entries: DirEntry[] = await Promise.all(
      capped.map(async (d) => {
        let size = 0;
        let mtimeMs = 0;
        try {
          const es = await fs.stat(path.join(abs, d.name));
          size = es.size;
          mtimeMs = es.mtimeMs;
        } catch {}
        return { name: d.name, dir: d.isDirectory(), size, mtimeMs };
      }),
    );
    entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    return {
      path: abs,
      kind: 'dir',
      size: names.length,
      mtimeMs: st.mtimeMs,
      content: null,
      truncated: names.length > capped.length,
      entries,
    };
  }
  if (!st.isFile()) throw new Error('not a regular file');
  const ext = extOf(abs);
  const base = path.basename(abs);

  // streamable kinds preview via /api/file/raw — no inline content needed
  const streamKind: FileKind | null = IMAGE_EXTS.has(ext)
    ? 'image'
    : ext === 'pdf'
      ? 'pdf'
      : AUDIO_EXTS.has(ext)
        ? 'audio'
        : VIDEO_EXTS.has(ext)
          ? 'video'
          : null;
  if (streamKind) {
    return { path: abs, kind: streamKind, size: st.size, mtimeMs: st.mtimeMs, content: null, truncated: false };
  }

  const truncated = st.size > MAX_INLINE;
  const buf = await readHead(abs, Math.min(st.size, MAX_INLINE));
  const text = buf.includes(0) ? null : decodeUtf8(buf);
  if (text === null) {
    return { path: abs, kind: 'binary', size: st.size, mtimeMs: st.mtimeMs, content: null, truncated: false };
  }

  const kind: FileKind =
    ext === 'md' || ext === 'markdown'
      ? 'markdown'
      : ext === 'html' || ext === 'htm'
        ? 'html'
        : CSV_EXTS.has(ext)
          ? 'csv'
          : CODE_EXTS.has(ext) || CODE_BASENAMES.has(base)
            ? 'code'
            : 'text';
  return { path: abs, kind, size: st.size, mtimeMs: st.mtimeMs, content: text, truncated };
}

async function readTextIfExists(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, 'utf8');
  } catch (e: unknown) {
    if (errCode(e) === 'ENOENT') return null;
    throw e;
  }
}

/** tmp + rename, with one `.bak.<ts>` of the previous contents; only the newest 3 survive. */
async function saveFileAtomic(abs: string, content: string): Promise<number> {
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  const prev = await readTextIfExists(abs);
  if (prev !== null && prev !== content) {
    await fs.writeFile(path.join(dir, `${base}.bak.${Date.now()}`), prev, 'utf8');
    const baks = (await fs.readdir(dir)).filter((f) => f.startsWith(`${base}.bak.`)).sort();
    for (const old of baks.slice(0, Math.max(0, baks.length - BACKUP_KEEP))) {
      await fs.unlink(path.join(dir, old)).catch(() => {});
    }
  }
  const tmp = path.join(dir, `.${base}.tmp.${process.pid}`);
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, abs);
  const st = await fs.stat(abs);
  return st.mtimeMs;
}

export function registerFileRoutes(app: FastifyInstance): void {
  app.get('/api/file', async (req, reply) => {
    const { path: raw } = req.query as { path?: string };
    let abs: string;
    try {
      abs = await safePath(raw ?? '');
    } catch (e: unknown) {
      return reply.code(400).send({ error: errMessage(e) });
    }
    try {
      return await readFileView(abs);
    } catch (e: unknown) {
      if (errCode(e) === 'ENOENT') return reply.code(404).send({ error: 'not found' });
      return reply.code(400).send({ error: errMessage(e) });
    }
  });

  app.get('/api/file/raw', async (req, reply) => {
    const { path: raw } = req.query as { path?: string };
    let abs: string;
    try {
      abs = await safePath(raw ?? '');
    } catch (e: unknown) {
      return reply.code(400).send({ error: errMessage(e) });
    }
    let size: number;
    try {
      const st = await fs.stat(abs);
      if (!st.isFile()) return reply.code(400).send({ error: 'not a regular file' });
      size = st.size;
    } catch (e: unknown) {
      if (errCode(e) === 'ENOENT') return reply.code(404).send({ error: 'not found' });
      return reply.code(400).send({ error: errMessage(e) });
    }
    const { download } = req.query as { download?: string };
    const mime = MIME_BY_EXT[extOf(abs)] ?? 'application/octet-stream';
    reply.header('x-content-type-options', 'nosniff').header('accept-ranges', 'bytes');
    if (download) {
      reply.header('content-disposition', `attachment; filename="${path.basename(abs).replace(/"/g, '')}"`);
    } else if (mime === 'text/html') {
      // never execute served HTML in the app origin — panel previews use a sandboxed iframe
      reply.header('content-security-policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    }
    if (mime === 'text/html') reply.header('x-frame-options', 'SAMEORIGIN');
    // Range support: Chrome's PDF viewer and <video>/<audio> seeking depend on it
    const range = (req.headers.range ?? '').match(/^bytes=(\d*)-(\d*)$/);
    if (range && (range[1] || range[2])) {
      let start = range[1] ? parseInt(range[1], 10) : Math.max(0, size - parseInt(range[2], 10));
      let end = range[1] && range[2] ? Math.min(parseInt(range[2], 10), size - 1) : size - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= size) {
        return reply.code(416).header('content-range', `bytes */${size}`).send();
      }
      return reply
        .code(206)
        .type(mime)
        .header('content-range', `bytes ${start}-${end}/${size}`)
        .header('content-length', String(end - start + 1))
        .send(createReadStream(abs, { start, end }));
    }
    return reply.type(mime).header('content-length', String(size)).send(createReadStream(abs));
  });

/** Inlined assets are capped so a preview cannot balloon into a huge response. */
const MAX_INLINE_ASSET = 6 * 1024 * 1024;

/**
 * Make a generated page self-contained.
 *
 * The preview is served sandboxed, which puts it on an opaque origin — and a
 * document on an opaque origin does not send our session cookie with its own
 * subresource requests, so a page's `<script src=…>` came back 401 and the
 * page's drawing code never had its data. Rather than weaken the sandbox, the
 * page's own local assets are folded into it: scripts and stylesheets become
 * inline, images and fonts become data URIs. Nothing is fetched at render time,
 * so nothing needs a cookie.
 *
 * Only relative paths that resolve inside the configured roots are inlined;
 * absolute URLs are left exactly as they are (and the CSP still blocks them).
 */
async function inlinePreviewAssets(html: string, baseDir: string): Promise<string> {
  const resolve = async (ref: string): Promise<string | null> => {
    if (/^[a-z]+:/i.test(ref) || ref.startsWith('//') || ref.startsWith('#')) return null;
    try {
      return await safePath(path.resolve(baseDir, ref.split('?')[0].split('#')[0]));
    } catch {
      return null;
    }
  };
  const readCapped = async (abs: string): Promise<Buffer | null> => {
    const st = await fs.stat(abs).catch(() => null);
    if (!st || !st.isFile() || st.size > MAX_INLINE_ASSET) return null;
    return fs.readFile(abs);
  };
  const dataURI = (abs: string, buf: Buffer): string =>
    `data:${MIME_BY_EXT[extOf(abs)] ?? 'application/octet-stream'};base64,${buf.toString('base64')}`;

  // <script src="…"></script>  →  <script>…</script>
  const scripts = [...html.matchAll(/<script\b([^>]*?)\ssrc=["']([^"']+)["']([^>]*)><\/script>/gi)];
  for (const match of scripts) {
    const abs = await resolve(match[2]);
    const buf = abs ? await readCapped(abs) : null;
    if (!buf) continue;
    // a closing tag inside the file would end our block early
    const body = buf.toString('utf8').replace(/<\/script>/gi, '<\\/script>');
    html = html.replace(match[0], `<script${match[1]}${match[3]}>\n${body}\n</script>`);
  }

  // <link rel="stylesheet" href="…">  →  <style>…</style>
  const links = [...html.matchAll(/<link\b[^>]*?href=["']([^"']+)["'][^>]*>/gi)];
  for (const match of links) {
    if (!/stylesheet/i.test(match[0])) continue;
    const abs = await resolve(match[1]);
    const buf = abs ? await readCapped(abs) : null;
    if (!buf) continue;
    html = html.replace(match[0], `<style>\n${buf.toString('utf8')}\n</style>`);
  }

  // <img src="…">, <source src="…">, <image href="…">  →  data: URIs
  const media = [...html.matchAll(/<(img|source|image|video|audio)\b[^>]*?\s(?:src|href|xlink:href)=["']([^"']+)["'][^>]*>/gi)];
  for (const match of media) {
    const abs = await resolve(match[2]);
    const buf = abs ? await readCapped(abs) : null;
    if (!buf) continue;
    html = html.replace(match[0], match[0].replace(match[2], dataURI(abs!, buf)));
  }

  return html;
}

  // ---- rendered preview -------------------------------------------------
  //
  // /api/file/raw serves HTML with scripts disabled, which is right for "show me
  // the source" but wrong for the thing people actually generate: a page that
  // draws itself. A page that draws its SVG from a script came out empty.
  //
  // This route exists so such a page can render:
  //   · the path is in the URL, so relative assets (preview.png next to it)
  //     resolve — a query-string URL made every relative link 404;
  //   · `sandbox allow-scripts` keeps the document on an OPAQUE origin, so its
  //     scripts cannot read the session cookie, reach localStorage, or touch the
  //     console around it — the same protection as before, minus the part that
  //     stopped the page drawing itself;
  //   · subresources are limited to this server, so a page cannot phone home.
  app.get('/api/preview/*', async (req, reply) => {
    const wildcard = (req.params as Record<string, string>)['*'] ?? '';
    let abs: string;
    try {
      abs = await safePath('/' + wildcard);
    } catch (e: unknown) {
      return reply.code(400).send({ error: errMessage(e) });
    }
    let size: number;
    try {
      const st = await fs.stat(abs);
      if (!st.isFile()) return reply.code(400).send({ error: 'not a regular file' });
      size = st.size;
    } catch (e: unknown) {
      if (errCode(e) === 'ENOENT') return reply.code(404).send({ error: 'not found' });
      return reply.code(400).send({ error: errMessage(e) });
    }

    const mime = MIME_BY_EXT[extOf(abs)] ?? 'application/octet-stream';
    reply.header('x-content-type-options', 'nosniff');

    if (mime === 'text/html') {
      const html = await inlinePreviewAssets(await fs.readFile(abs, 'utf8'), path.dirname(abs));
      reply.header(
        'content-security-policy',
        [
          // opaque origin: the page's scripts cannot read the session cookie,
          // reach storage, or touch the console around it
          'sandbox allow-scripts allow-popups',
          "default-src 'none'",
          "img-src data: blob:",
          "style-src 'unsafe-inline'",
          "script-src 'unsafe-inline' 'unsafe-eval' blob:",
          "font-src data:",
          "media-src data: blob:",
        ].join('; '),
      );
      return reply.type('text/html; charset=utf-8').send(html);
    }

    return reply.type(mime).header('content-length', String(size)).send(createReadStream(abs));
  });

  app.put('/api/file/save', async (req, reply) => {
    // `mtimeMs` is the version the client opened; leave it out to overwrite whatever is there
    const { path: raw, content, mtimeMs: opened } = (req.body ?? {}) as { path?: string; content?: string; mtimeMs?: unknown };
    if (typeof content !== 'string') return reply.code(400).send({ error: 'content required' });
    if (opened !== undefined && opened !== null && (typeof opened !== 'number' || !Number.isFinite(opened)))
      return reply.code(400).send({ error: 'mtimeMs must be a number' });
    let abs: string;
    try {
      abs = await safePath(raw ?? '');
    } catch (e: unknown) {
      return reply.code(400).send({ error: errMessage(e) });
    }
    try {
      if (typeof opened === 'number') {
        const st = await fs.stat(abs).catch((e: unknown) => {
          if (errCode(e) === 'ENOENT') return null;
          throw e;
        });
        // sub-millisecond slack: the number has been through JSON and a filesystem with coarser stamps
        if (!st || Math.abs(st.mtimeMs - opened) > 1) {
          return reply.code(409).send({
            error: st
              ? 'This file changed on disk after you opened it. Saving now would overwrite those changes.'
              : 'This file was deleted or moved on disk after you opened it.',
            conflict: true,
            mtimeMs: st ? st.mtimeMs : null,
          });
        }
      }
      const mtimeMs = await saveFileAtomic(abs, content);
      return { ok: true, path: abs, mtimeMs };
    } catch (e: unknown) {
      return reply.code(400).send({ error: errMessage(e) });
    }
  });
}

// ---------------------------------------------------------------------------
// WS: per-socket file watchers
// ---------------------------------------------------------------------------

type Send = (msg: Record<string, unknown>) => void;
type Watcher = ReturnType<typeof chokidar.watch>;

interface WatchEntry {
  watcher: Watcher;
  /** how many times this socket asked for this path; unwatch decrements */
  count: number;
}

/** socket → abs path → watcher. Watch events go to the owning socket only. */
const watchersBySocket = new WeakMap<WebSocket, Map<string, WatchEntry>>();

export interface FileWatchMessage {
  type?: string;
  path?: string;
}

export async function handleFileWatch(socket: WebSocket, msg: FileWatchMessage, send: Send): Promise<void> {
  const abs = await safePath(msg.path ?? '');
  if (msg.type === 'file.unwatch') {
    const map = watchersBySocket.get(socket);
    const entry = map?.get(abs);
    if (!map || !entry) return;
    entry.count -= 1;
    if (entry.count > 0) return;
    map.delete(abs);
    if (map.size === 0) watchersBySocket.delete(socket);
    await entry.watcher.close().catch(() => {});
    return;
  }

  let map = watchersBySocket.get(socket);
  if (!map) {
    map = new Map<string, WatchEntry>();
    watchersBySocket.set(socket, map);
  }
  const existing = map.get(abs);
  if (existing) {
    existing.count += 1;
    return;
  }
  if (map.size >= MAX_WATCHERS_PER_SOCKET) throw new Error('too many watched files');

  const watcher = chokidar.watch(abs, {
    ignoreInitial: true,
    depth: 0,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
  });
  const onChange = () => {
    void fs
      .stat(abs)
      .then((st) => send({ type: 'file.changed', path: abs, mtimeMs: st.mtimeMs }))
      .catch(() => {});
  };
  // editors that save via rename replace the inode: chokidar reports unlink + add
  watcher.on('change', onChange).on('add', onChange);
  watcher.on('error', () => {});
  map.set(abs, { watcher, count: 1 });
}

export function cleanupFileWatchers(socket: WebSocket): void {
  const map = watchersBySocket.get(socket);
  if (!map) return;
  watchersBySocket.delete(socket);
  for (const entry of map.values()) void entry.watcher.close().catch(() => {});
}
