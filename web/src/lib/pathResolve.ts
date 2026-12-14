import { api } from '../api';
import { useStore } from '../store';
import type { ChatItem } from '../types';

/**
 * Where a relative path in a chat (`src/services/retrieval.py`) most likely lives,
 * judged by what the chat's own tools touched, newest first: every folder above a file
 * it read or edited, every folder it `cd`-ed into or named in a command. A workspace
 * holds several repos — and several copies of one repo — so the chat's folder alone
 * is often the wrong base.
 */
function contextCandidates(items: ChatItem[], rel: string, cwd: string): string[] {
  const out: string[] = [];
  const suffix = '/' + rel;
  const add = (p: string) => {
    if (out.length < 40 && !out.includes(p)) out.push(p);
  };
  /** A path the chat touched → the file itself if it is the one, else `<ancestor>/rel` for each folder above it. */
  const consider = (raw: string) => {
    const p = raw.replace(/[),;:'"`]+$/, '').replace(/\/+$/, '');
    if (!p.startsWith('/') && !p.startsWith('~/')) return;
    if (p.endsWith(suffix)) return add(p);
    let dir = /\.[A-Za-z0-9]+$/.test(p.slice(p.lastIndexOf('/') + 1)) ? p.slice(0, p.lastIndexOf('/')) : p;
    for (let hops = 0; dir && dir !== '/' && hops < 8; hops++) {
      add(dir + suffix);
      if (cwd && dir === cwd) break;
      dir = dir.slice(0, dir.lastIndexOf('/'));
    }
  };
  for (let i = items.length - 1; i >= 0 && out.length < 40; i--) {
    const it = items[i];
    if (it.kind !== 'tool_use') continue;
    const input = (it.input ?? {}) as Record<string, unknown>;
    for (const key of ['file_path', 'path', 'notebook_path']) if (typeof input[key] === 'string') consider(input[key] as string);
    if (typeof input.command === 'string') for (const tok of input.command.match(/(?:~\/|\/)[\w./@-]+/g) ?? []) consider(tok);
  }
  return out;
}

/**
 * Open a relative path from a chat at the right file: the chat's folder, else where
 * its tools worked, else a search under the folder. Several matches open Find a file
 * with the path typed in, so the right copy is one tap away.
 */
export async function openRelativePath(rel: string, line?: number): Promise<void> {
  const s = useStore.getState();
  const chat = s.activeChatId ? s.chats[s.activeChatId] : null;
  const cwd = (chat?.cwd ?? s.home).replace(/\/+$/, '');
  const clean = rel.replace(/^\.\//, '');
  const opts = line ? { line } : undefined;
  try {
    const r = await api.send<{ matches: string[] }>('POST', '/api/files/resolve', {
      root: cwd,
      rel: clean,
      candidates: contextCandidates(chat?.items ?? [], clean, cwd),
    });
    if (r.matches.length === 1) return void s.openFile(r.matches[0], opts);
    if (r.matches.length > 1) return s.openFileFinder(cwd, clean, line);
  } catch {
    /* fall through: the panel says plainly that the file is not there */
  }
  void s.openFile(`${cwd}/${clean}`, opts);
}
