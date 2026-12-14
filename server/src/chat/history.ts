import * as store from '../db.js';

/**
 * A chat's stored conversation as plain text turns. Two readers: the API fallback
 * (resends it as the conversation) and the engine, which hands it to a fresh
 * Claude Code session when the original transcript is gone from `~/.claude`.
 */
export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

/** The CLI's synthetic replies ("You've hit your session limit · resets 3pm") are not answers. */
export const SYNTHETIC = '<synthetic>';

/**
 * The stored conversation as alternating text turns, oldest first. Tool calls,
 * tool results, thinking and subagent traffic stay out; consecutive turns of one
 * role merge, so a question that hit the limit and the retry typed after it
 * become one user turn.
 */
export function storedTurns(chatId: string): Turn[] {
  const turns: Turn[] = [];
  const push = (role: Turn['role'], text: string) => {
    if (!text.trim()) return;
    const last = turns[turns.length - 1];
    if (last?.role === role) last.content += `\n\n${text}`;
    else turns.push({ role, content: text });
  };
  for (const row of store.chatTranscriptRows(chatId)) {
    let msg: any;
    try {
      msg = JSON.parse(row.payload);
    } catch {
      continue; // stored rows are written by us, but parse defensively anyway
    }
    if (row.type === 'user_message') {
      push('user', String(msg.text ?? ''));
      continue;
    }
    const ev = msg.event;
    if (!ev || ev.parent_tool_use_id || ev.message?.model === SYNTHETIC) continue;
    const blocks: any[] = Array.isArray(ev.message?.content) ? ev.message.content : [];
    push('assistant', blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n\n'));
  }
  while (turns[0]?.role === 'assistant') turns.shift();
  return turns;
}

/** Keep the newest turns that fit the budget; the newest one always goes whole. */
export function trimTurns(turns: Turn[], budget: number): { kept: Turn[]; dropped: number } {
  let used = 0;
  let start = turns.length;
  while (start > 0) {
    const size = turns[start - 1].content.length;
    if (start < turns.length && used + size > budget) break;
    used += size;
    start--;
  }
  while (start < turns.length && turns[start].role === 'assistant') start++;
  return { kept: turns.slice(start), dropped: start };
}

/** Enough for a long conversation's recent past without eating the fresh session's context. */
const RESTORE_BUDGET = 60_000;

/**
 * What a fresh session needs when the one it replaces cannot be resumed: the
 * earlier conversation as a preamble, and the message still waiting for an answer.
 *
 * The CLI deletes transcripts older than `cleanupPeriodDays` (30 by default), so
 * an old chat's session id resolves to nothing. This store still has the
 * conversation — without this the "fresh session" started with no memory of it
 * and the message that triggered the restart was never answered at all.
 *
 * `pending` is the trailing unanswered user turn ('' when the last turn was answered).
 */
export function restoredContext(chatId: string): { preamble: string; pending: string } {
  const turns = storedTurns(chatId);
  const last = turns[turns.length - 1];
  const pending = last?.role === 'user' ? turns.pop()!.content : '';
  if (!turns.length) return { preamble: '', pending };
  const { kept, dropped } = trimTurns(turns, RESTORE_BUDGET);
  if (!kept.length) return { preamble: '', pending };
  const body = kept.map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`).join('\n\n');
  const preamble = [
    '[Restored by Control Cabin. The original Claude Code session behind this chat is no longer on disk, so this is a new session.',
    `Below is the earlier conversation as text${dropped ? ` (the oldest ${dropped} turns are omitted)` : ''}; tool calls and their results are not included.`,
    'Treat it as background and continue from it — do not answer it again.]',
    '',
    '<earlier_conversation>',
    body,
    '</earlier_conversation>',
    '',
    '',
  ].join('\n');
  return { preamble, pending };
}
