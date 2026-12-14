import { promises as fs } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { userPaths, safeName } from './paths.js';
import { readTextIfExists, writeFileSafe, deleteFileSafe } from '../lib/files.js';

export interface MemoryFile {
  file: string;
  name: string | null;
  description: string | null;
  type: string | null;
  body: string;
}

function memDir(projectId: string): string {
  // encoded project dirs legitimately start with '-' (e.g. -home-user-projects-x)
  if (!/^[a-zA-Z0-9-]+$/.test(projectId) || projectId.includes('..')) throw new Error(`bad project id: ${projectId}`);
  return path.join(userPaths.projectsDir, projectId, 'memory');
}

export async function listMemory(projectId: string): Promise<Omit<MemoryFile, 'body'>[]> {
  const dir = memDir(projectId);
  const files = (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md');
  const out: Omit<MemoryFile, 'body'>[] = [];
  for (const f of files) {
    const raw = await readTextIfExists(path.join(dir, f));
    if (raw === null) continue;
    try {
      const g = matter(raw);
      out.push({
        file: f,
        name: g.data?.name ?? null,
        description: g.data?.description ?? null,
        type: g.data?.metadata?.type ?? null,
      });
    } catch {
      out.push({ file: f, name: null, description: null, type: null });
    }
  }
  return out;
}

export async function readMemory(projectId: string, file: string): Promise<{ file: string; content: string }> {
  const content = await readTextIfExists(path.join(memDir(projectId), safeName(file)));
  if (content === null) throw new Error('not found');
  return { file, content };
}

/** Write a memory file and keep the MEMORY.md index in sync. */
export async function writeMemory(projectId: string, file: string, content: string): Promise<void> {
  const dir = memDir(projectId);
  const fname = safeName(file);
  await writeFileSafe(path.join(dir, fname), content);
  await syncIndexEntry(projectId, fname, content);
}

export async function deleteMemory(projectId: string, file: string): Promise<void> {
  const dir = memDir(projectId);
  const fname = safeName(file);
  await deleteFileSafe(path.join(dir, fname));
  await removeIndexEntry(projectId, fname);
}

async function syncIndexEntry(projectId: string, fname: string, content: string): Promise<void> {
  let title = fname.replace(/\.md$/, '');
  let hook = '';
  try {
    const g = matter(content);
    if (g.data?.name) title = g.data.name;
    if (g.data?.description) hook = g.data.description;
  } catch {}
  const indexPath = path.join(memDir(projectId), 'MEMORY.md');
  const raw = (await readTextIfExists(indexPath)) ?? '# Memory Index\n';
  const line = `- [${title}](${fname})${hook ? ` — ${hook}` : ''}`;
  const lines = raw.split('\n').filter((l) => !l.includes(`](${fname})`));
  lines.push(line);
  await writeFileSafe(indexPath, lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n');
}

async function removeIndexEntry(projectId: string, fname: string): Promise<void> {
  const indexPath = path.join(memDir(projectId), 'MEMORY.md');
  const raw = await readTextIfExists(indexPath);
  if (raw === null) return;
  await writeFileSafe(indexPath, raw.split('\n').filter((l) => !l.includes(`](${fname})`)).join('\n'));
}
