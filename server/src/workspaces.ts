import type { FastifyInstance } from 'fastify';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getPref, setPref } from './db.js';
import { safePath } from './fileview.js';

/**
 * Workspaces: the few folders someone actually works in, one tap away at the top of
 * the sidebar. Choosing one scopes the chat list to chats under it and makes it the
 * default folder for a new chat, a terminal, the file browser, Review and Memory.
 * Stored server-side (prefs) so every device sees the same list; which one is
 * active is a per-device choice kept by the client.
 */
export interface Workspace {
  id: string;
  name: string;
  path: string;
}

const KEY = 'workspaces';

export function listWorkspaces(): Workspace[] {
  const list = getPref<Workspace[]>(KEY, []);
  return Array.isArray(list) ? list : [];
}

async function validate(input: unknown): Promise<Workspace[]> {
  if (!Array.isArray(input) || input.length > 20) throw new Error('expected a list of at most 20 workspaces');
  const out: Workspace[] = [];
  for (const w of input as Partial<Workspace>[]) {
    const name = String(w?.name ?? '').trim().slice(0, 40);
    if (!name) throw new Error('every workspace needs a name');
    const abs = await safePath(String(w?.path ?? ''));
    const st = await fs.stat(abs).catch(() => null);
    if (!st?.isDirectory()) throw new Error(`not a folder: ${abs}`);
    if (out.some((o) => o.path === abs)) continue;
    let id = String(w?.id ?? '').match(/^[a-z0-9-]{1,40}$/)?.[0] ?? path.basename(abs).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30);
    // ids key the client's choice — never two alike
    for (let n = 2; out.some((o) => o.id === id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
    out.push({ id, name, path: abs });
  }
  return out;
}

export function registerWorkspaceRoutes(app: FastifyInstance): void {
  app.get('/api/workspaces', async () => listWorkspaces());
  app.put('/api/workspaces', async (req, reply) => {
    try {
      const list = await validate((req.body as { workspaces?: unknown } | null)?.workspaces);
      setPref(KEY, list);
      return list;
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error)?.message ?? e) });
    }
  });
}
