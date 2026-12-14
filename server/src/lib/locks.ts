/** A Claude session may be driven by the chat engine OR attached to a terminal — never both. */
const locks = new Map<string, 'chat' | 'pty'>();

export function acquire(sessionId: string, kind: 'chat' | 'pty'): void {
  const cur = locks.get(sessionId);
  if (cur && cur !== kind) throw new Error(`session ${sessionId} is busy (${cur}); close it there first`);
  locks.set(sessionId, kind);
}

export function release(sessionId: string): void {
  locks.delete(sessionId);
}

export function holder(sessionId: string): 'chat' | 'pty' | null {
  return locks.get(sessionId) ?? null;
}
