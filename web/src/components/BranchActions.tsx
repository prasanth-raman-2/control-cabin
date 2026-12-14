import { useState, type ReactNode } from 'react';
import { ArrowClockwise, CircleNotch, ClockCounterClockwise, GitBranch, PencilSimple } from '@phosphor-icons/react';
import { useStore } from '../store';
import type { RewindResult } from '../types';
import { ConfirmDialog } from './ui-dialogs';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { ChatItem } from '../types';

/**
 * Where a chat can be branched. Every branch is cut at a turn boundary and named by
 * an assistant message id — the server finds the turn from it (see server chat/fork.ts):
 *  - `user`: branch from just before this message (edit it, or resend it = regenerate);
 *    `anchor` is the newest assistant message before it, null for the first message.
 *  - `end`: the last item of an answer; branch after it. `last` = the chat's final answer.
 */
export type BranchPoint =
  | { kind: 'user'; anchor: string | null; text: string; uuid?: string }
  | { kind: 'end'; anchor: string; last: boolean };

/** Assistant items are keyed `${messageId}:${block}` (see handleEvent in store.ts). Only
 *  real API message ids (and API-fallback ones) can be branched from — transcript-hydrated
 *  items are keyed by entry uuid and synthetic ones by a random id the server never saw. */
function messageIdOf(it: ChatItem): string | null {
  if (it.kind !== 'text' && it.kind !== 'thinking' && it.kind !== 'tool_use') return null;
  const i = it.key.lastIndexOf(':');
  const id = i > 0 ? it.key.slice(0, i) : null;
  return id && /^(msg_|fallback-)[\w-]+$/.test(id) ? id : null;
}

export function branchPoints(items: ChatItem[]): Map<number, BranchPoint> {
  const out = new Map<number, BranchPoint>();
  let newest: string | null = null; // newest assistant message seen so far
  let inTurn: string | null = null; // newest assistant message of the current answer
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === 'user') {
      if (!it.queued) out.set(i, { kind: 'user', anchor: newest, text: it.text, uuid: it.uuid });
      inTurn = null;
      continue;
    }
    const id = messageIdOf(it);
    if (id) newest = inTurn = id;
    const next = items[i + 1];
    if (inTurn && (!next || next.kind === 'user')) out.set(i, { kind: 'end', anchor: inTurn, last: !next });
  }
  return out;
}

/** The user message the final answer replies to — what "Regenerate" sends again. */
export function lastPrompt(points: Map<number, BranchPoint>): { anchor: string | null; text: string } | null {
  let found: { anchor: string | null; text: string } | null = null;
  for (const p of points.values()) if (p.kind === 'user') found = p;
  return found;
}

/** Revealed on hover/focus; always shown on touch screens and for the final answer. */
const REVEAL =
  'opacity-0 transition-opacity duration-[var(--motion-fast)] ease-[var(--motion-ease)] group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 touch:opacity-100';

function ActionButton({
  label,
  busy,
  disabled,
  onClick,
  children,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" className="touch:size-8" disabled={disabled} onClick={onClick} aria-label={label}>
          {busy ? <CircleNotch className="animate-spin" /> : children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export default function BranchActions({
  chatId,
  point,
  running,
  retry,
}: {
  chatId: string;
  point: BranchPoint;
  /** a turn is in flight: the final answer is not finished, so it cannot be cut yet */
  running: boolean;
  /** for the final answer: the prompt it answered, to send again */
  retry?: { anchor: string | null; text: string } | null;
}) {
  const forkChat = useStore((s) => s.forkChat);
  const [busy, setBusy] = useState<'branch' | 'edit' | 'retry' | 'restore' | null>(null);
  /** a dry run's answer, waiting for the user to confirm the real restore */
  const [preview, setPreview] = useState<RewindResult | null>(null);
  const home = useStore((s) => s.home);

  async function previewRestore() {
    if (busy || point.kind !== 'user' || !point.uuid) return;
    setBusy('restore');
    try {
      const r = await useStore.getState().rewindFiles(chatId, point.uuid, true);
      if (!r.canRewind) useStore.getState().toast(r.error || 'There is nothing to restore for this message.', 'error');
      else if (!r.filesChanged?.length) useStore.getState().toast('No files were changed after this message — nothing to restore.');
      else setPreview(r);
    } finally {
      setBusy(null);
    }
  }

  async function restore() {
    if (point.kind !== 'user' || !point.uuid) return;
    const files = preview?.filesChanged?.length ?? 0;
    setPreview(null);
    setBusy('restore');
    try {
      const r = await useStore.getState().rewindFiles(chatId, point.uuid, false);
      if (r.canRewind) useStore.getState().toast(`Restored ${files} file${files === 1 ? '' : 's'} to before this message.`);
      else useStore.getState().toast(r.error || 'The files could not be restored.', 'error');
    } finally {
      setBusy(null);
    }
  }

  async function go(kind: 'branch' | 'edit' | 'retry') {
    if (busy) return;
    setBusy(kind);
    try {
      if (kind === 'edit' && point.kind === 'user') await forkChat(chatId, point.anchor, { kind, prefill: point.text });
      else if (kind === 'retry' && retry) await forkChat(chatId, retry.anchor, { kind, resend: retry.text });
      else if (kind === 'branch' && point.kind === 'end') await forkChat(chatId, point.anchor, { kind });
    } finally {
      setBusy(null);
    }
  }

  if (point.kind === 'user') {
    const short = (p: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);
    return (
      <div className={cn('-mt-1.5 mb-1 flex justify-end gap-0.5', REVEAL)}>
        {point.uuid && (
          <ActionButton
            label="Restore files to before this message"
            busy={busy === 'restore'}
            disabled={!!busy || running}
            onClick={() => void previewRestore()}
          >
            <ClockCounterClockwise />
          </ActionButton>
        )}
        <ActionButton label="Edit in a new branch" busy={busy === 'edit'} disabled={!!busy} onClick={() => void go('edit')}>
          <PencilSimple />
        </ActionButton>
        <ConfirmDialog
          open={!!preview}
          title={`Restore ${preview?.filesChanged?.length ?? 0} file${preview?.filesChanged?.length === 1 ? '' : 's'}?`}
          description={
            <span className="block space-y-2">
              <span className="block">
                Every file Claude changed after this message goes back to how it was before it
                {preview?.insertions != null || preview?.deletions != null
                  ? ` (${preview?.insertions ?? 0} lines added and ${preview?.deletions ?? 0} removed will be undone)`
                  : ''}
                . Files it created are deleted. The conversation itself stays as it is; changes made outside Claude, or by
                shell commands, are not tracked.
              </span>
              <span className="mono block max-h-40 overflow-y-auto text-[11px]">
                {(preview?.filesChanged ?? []).map((f) => (
                  <span key={f} className="block truncate">
                    {short(f)}
                  </span>
                ))}
              </span>
            </span>
          }
          confirmLabel="Restore files"
          destructive
          onOpenChange={(o) => !o && setPreview(null)}
          onConfirm={() => void restore()}
        />
      </div>
    );
  }
  if (point.last && running) return null;
  return (
    <div className={cn('mb-2 flex items-center gap-0.5', !point.last && REVEAL)}>
      <ActionButton label="Branch from here" busy={busy === 'branch'} disabled={!!busy} onClick={() => void go('branch')}>
        <GitBranch />
      </ActionButton>
      {point.last && retry && (
        <ActionButton label="Regenerate in a new branch" busy={busy === 'retry'} disabled={!!busy} onClick={() => void go('retry')}>
          <ArrowClockwise />
        </ActionButton>
      )}
    </div>
  );
}
