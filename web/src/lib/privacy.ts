/**
 * Work mode (the briefcase in the header): chats, projects and search hits under the
 * server's `[privacy] private_folders` are hidden. The server filters the lists it
 * sends (`?scope=work`); this covers what the client already holds — open chats.
 * A per-device choice, so a phone can stay personal while the laptop works.
 */
const KEY = 'cc.workMode';

export function readWorkMode(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0'; // on unless this device turned it off
  } catch {
    return true;
  }
}

export function storeWorkMode(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {}
}

export function isPrivateCwd(cwd: string | null | undefined, folders: string[]): boolean {
  if (!cwd) return false;
  return folders.some((f) => cwd === f || cwd.startsWith(f + '/'));
}
