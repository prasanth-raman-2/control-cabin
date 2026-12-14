import { useState } from 'react';
import { Check, ListChecks, PencilSimpleLine } from '@phosphor-icons/react';
import { useStore } from '../store';
import type { PermRequest } from '../types';
import { Markdown } from './Message';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

/**
 * Plan mode's hand-off (the ExitPlanMode tool): the plan as Claude wrote it, and the
 * choice of how to go on — approve and let edits through, approve but keep asking per
 * edit, or keep planning with a note. Approving switches the chat's permission mode
 * first, then lets the tool run, the same order the CLI uses.
 */
export default function PlanApproval({ chatId, perm }: { chatId: string; perm: PermRequest }) {
  const answer = useStore((s) => s.answerPermission);
  const setPermMode = useStore((s) => s.setPermMode);
  const [note, setNote] = useState('');
  const [noting, setNoting] = useState(false);
  const plan = String((perm.input as { plan?: unknown } | null)?.plan ?? '').trim();

  const approve = (mode: 'acceptEdits' | 'default') => {
    setPermMode(chatId, mode);
    answer(chatId, perm.requestId, true);
  };

  return (
    <div className="my-3 rounded-lg border border-primary/40 bg-card p-3 text-sm">
      <div className="mb-2 flex items-center gap-2 font-semibold">
        <ListChecks size={16} className="text-primary" />
        Claude’s plan — ready to start?
      </div>
      <div className="mb-3 max-h-[50vh] overflow-y-auto rounded-md border border-border bg-background/60 px-3 py-2">
        {plan ? <Markdown text={plan} /> : <span className="text-muted-foreground">(no plan text)</span>}
      </div>
      {noting && (
        <Textarea
          autoFocus
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What should change in the plan?"
          className="mb-2 min-h-16"
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="font-semibold" onClick={() => approve('acceptEdits')}>
          <Check size={14} weight="bold" />
          Approve & auto-accept edits
        </Button>
        <Button size="sm" variant="secondary" onClick={() => approve('default')}>
          Approve, ask before each edit
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (!noting) return setNoting(true);
            answer(
              chatId,
              perm.requestId,
              false,
              false,
              undefined,
              note.trim() ? `Keep planning. The user's feedback on the plan: ${note.trim()}` : 'Keep planning — the user is not ready to start yet.',
            );
          }}
        >
          <PencilSimpleLine size={14} />
          {noting ? 'Send & keep planning' : 'Keep planning'}
        </Button>
      </div>
    </div>
  );
}
