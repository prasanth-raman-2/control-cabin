import type { FastifyInstance } from 'fastify';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { denied, safePath } from './fileview.js';

/**
 * "Find a file" for a workspace: every file under a folder, matched by name as you
 * type. A plain walk (no ripgrep on every machine) that skips the folders nobody
 * opens by hand, capped so a huge tree answers quickly, cached briefly per root so
 * each keystroke is a filter, not a walk.
 */
const SKIP = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.cache', '.turbo', '.venv', 'venv', 'env',
  '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache', 'target', 'coverage', '.idea', '.vscode', '.gradle',
  'Pods', 'DerivedData', '.terraform', 'site-packages',
]);
const MAX_FILES = 60_000;
const MAX_DEPTH = 14;
const TTL_MS = 30_000;

const MAX_ROOTS = 12;

interface Listing {
  files: string[];
  truncated: boolean;
}

/** One walk per root: finished ones are kept for TTL_MS, a running one is shared by every caller. */
const cache = new Map<string, { at: number; listing: Promise<Listing> }>();

function sweep(): void {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at >= TTL_MS) cache.delete(k);
  // a Map keeps insertion order, so the first keys are the oldest walks
  while (cache.size > MAX_ROOTS) cache.delete(cache.keys().next().value as string);
}

function listFiles(root: string): Promise<Listing> {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.listing;
  const entry = { at: Date.now(), listing: walk(root) };
  cache.delete(root);
  cache.set(root, entry);
  sweep();
  // the TTL counts from when the walk finished; a failed walk is not kept
  entry.listing.then(
    () => {
      entry.at = Date.now();
    },
    () => {
      if (cache.get(root) === entry) cache.delete(root);
    },
  );
  return entry.listing;
}

async function walk(root: string): Promise<Listing> {
  const files: string[] = [];
  let truncated = false;
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    const ents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of ents) {
      if (e.name.startsWith('.') && e.name !== '.env.example' && e.name !== '.github' && e.name !== '.claude') {
        if (e.isDirectory() || SKIP.has(e.name)) continue;
      }
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && depth < MAX_DEPTH) queue.push({ dir: abs, depth: depth + 1 });
      } else if (e.isFile()) {
        // what the file API would refuse to open is not offered either
        if (denied(abs)) continue;
        files.push(path.relative(root, abs));
        if (files.length >= MAX_FILES) {
          truncated = true;
          queue.length = 0;
          break;
        }
      }
    }
  }
  return { files, truncated };
}

/**
 * Subsequence match, scored: contiguous runs, a hit in the file name, and shorter paths win.
 * `null` is "no match" — a real score may well be negative (a long path, a scattered match).
 */
function score(rel: string, q: string): number | null {
  const hay = rel.toLowerCase();
  const base = hay.slice(hay.lastIndexOf('/') + 1);
  if (base === q) return 10_000 - rel.length;
  if (base.startsWith(q)) return 8_000 - rel.length;
  if (base.includes(q)) return 6_000 - rel.length;
  if (hay.includes(q)) return 4_000 - rel.length;
  let i = 0;
  let run = 0;
  let s = 0;
  for (const ch of hay) {
    if (ch === q[i]) {
      i++;
      run++;
      s += run * 2;
      if (i === q.length) break;
    } else run = 0;
  }
  // always below the substring tiers above, whatever the path length
  return i === q.length ? Math.min(s, 3_000) - rel.length / 10 - 1_000 : null;
}

async function isFile(p: string): Promise<boolean> {
  return !!(await fs.stat(p).catch(() => null))?.isFile();
}

export function registerFileFindRoutes(app: FastifyInstance): void {
  /**
   * Which real file a relative path in a chat means (`src/services/retrieval.py`). A
   * workspace often holds several repos — and several copies of one repo — so the
   * chat's folder alone is not enough: try it, then the places the chat's own tools
   * touched (`candidates`, newest first), then every file under the folder that ends
   * with that path. Several matches go back to the client to pick from.
   */
  app.post('/api/files/resolve', async (req, reply) => {
    const body = (req.body ?? {}) as { root?: unknown; rel?: unknown; candidates?: unknown };
    const rel = String(body.rel ?? '').replace(/^\.\//, '');
    if (!rel || rel.length > 500 || rel.includes('\0') || rel.split('/').includes('..') || rel.startsWith('/'))
      return reply.code(400).send({ error: 'bad path' });
    let root: string;
    try {
      root = await safePath(String(body.root ?? ''));
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message) });
    }
    const direct = path.join(root, rel);
    // only what the file API would open: inside the roots after symlinks, and not a secret/state file
    const directOk = await safePath(direct).then(
      (real) => !denied(direct) && !denied(real),
      () => false,
    );
    if (directOk && (await isFile(direct))) return { matches: [direct], via: 'folder' };
    const cands = Array.isArray(body.candidates) ? body.candidates.slice(0, 40) : [];
    for (const c of cands) {
      try {
        const abs = await safePath(String(c));
        if ((abs === rel || abs.endsWith('/' + rel)) && (await isFile(abs))) return { matches: [abs], via: 'chat' };
      } catch {
        /* outside the roots or malformed — just not a match */
      }
    }
    const { files } = await listFiles(root);
    const matches = files
      .filter((f) => f === rel || f.endsWith('/' + rel))
      .map((f) => path.join(root, f))
      .filter((p) => !denied(p))
      .slice(0, 30);
    return { matches, via: 'search' };
  });

  app.get('/api/files/find', async (req, reply) => {
    const { root, q, limit } = req.query as { root?: string; q?: string; limit?: string };
    let abs: string;
    try {
      abs = await safePath(root ?? '');
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message) });
    }
    const st = await fs.stat(abs).catch(() => null);
    if (!st?.isDirectory()) return reply.code(400).send({ error: 'not a folder' });
    const query = (q ?? '').trim().toLowerCase().replace(/\s+/g, '');
    const n = Math.min(200, Math.max(1, parseInt(limit ?? '', 10) || 50));
    const { files, truncated } = await listFiles(abs);
    const hits = query
      ? files
          .map((rel) => ({ rel, s: score(rel, query) }))
          .filter((h): h is { rel: string; s: number } => h.s !== null)
          .sort((a, b) => b.s - a.s)
          .slice(0, n)
          .map((h) => h.rel)
      : [];
    return { root: abs, total: files.length, truncated, results: hits.map((rel) => ({ rel, path: path.join(abs, rel) })) };
  });
}
