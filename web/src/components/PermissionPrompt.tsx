import { Check, ShieldCheck, Warning, X } from '@phosphor-icons/react';
import { useStore } from '../store';
import type { PermRequest } from '../types';
import { Button } from '@/components/ui/button';
import PlanApproval from './PlanApproval';

export default function PermissionPrompt({ chatId, perm }: { chatId: string; perm: PermRequest }) {
  const answer = useStore((s) => s.answerPermission);
  // plan mode's hand-off reads as a plan to approve, not a tool call to allow
  if (perm.toolName === 'ExitPlanMode') return <PlanApproval chatId={chatId} perm={perm} />;
  const input = JSON.stringify(perm.input, null, 2);
  const hasSuggestions = perm.suggestions.length > 0;

  return (
    <div className="my-2 rounded-lg border border-highlight/50 bg-highlight/10 p-3 text-sm">
      <div className="mb-2 flex items-center gap-2">
        <Warning size={16} className="shrink-0 text-highlight" />
        <span>
          Claude wants to use <b className="mono">{perm.toolName}</b>
        </span>
      </div>
      <pre className="mono mb-3 max-h-40 overflow-y-auto rounded-md border border-border bg-card/70 p-2 text-[12px] whitespace-pre-wrap text-secondary-foreground">
        {input.length > 2000 ? input.slice(0, 2000) + '…' : input}
      </pre>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => answer(chatId, perm.requestId, true)} className="font-semibold">
          <Check size={14} weight="bold" />
          Allow
        </Button>
        {hasSuggestions && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => answer(chatId, perm.requestId, true, true)}
            className="bg-accent text-accent-foreground hover:bg-accent/80"
            title="Applies the suggested permission rule so this won't be asked again"
          >
            <ShieldCheck size={14} />
            Always allow
          </Button>
        )}
        <Button size="sm" variant="destructive" onClick={() => answer(chatId, perm.requestId, false)}>
          <X size={14} weight="bold" />
          Deny
        </Button>
      </div>
    </div>
  );
}
