import { config } from '../config.js';

/**
 * Work mode: chats, projects and search hits whose folder is under one of
 * `[privacy] private_folders` stay out of every list the client asks for with
 * `?scope=work`. It is a filter on what is shown, not access control — the same
 * session cookie can still open a private chat by id.
 */

/** True when `dir` is a private folder or lives under one. */
export function isPrivatePath(dir: string | null | undefined): boolean {
  if (!dir) return false;
  return config.privateFolders.some((f) => dir === f || dir.startsWith(f + '/'));
}

/** Same test for a `~/.claude/projects/<id>` whose real path never resolved: ids are the path with every non-alphanumeric as `-`. */
export function isPrivateProjectId(id: string): boolean {
  return config.privateFolders.some((f) => {
    const enc = f.replace(/[^a-zA-Z0-9]/g, '-');
    return id === enc || id.startsWith(enc + '-');
  });
}

/** `?scope=work` on a list request. */
export function workScope(query: unknown): boolean {
  return (query as { scope?: string } | null)?.scope === 'work';
}
