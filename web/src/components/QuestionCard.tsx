import { useMemo, useState } from 'react';
import { CheckCircle, PencilSimple } from '@phosphor-icons/react';
import { useStore } from '../store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { PermRequest } from '../types';

/**
 * The agent asking *you* something.
 *
 * `AskUserQuestion` arrives as a permission request — the CLI raises it even
 * under bypassPermissions — and the answers ride back on the tool input as
 * `answers`, keyed by the question text. Rendered as a generic tool card it was
 * a wall of JSON with no way to reply, so the tool ran on and reported "The
 * user did not answer the questions."
 */
export interface AskQuestion {
  question: string;
  header: string;
  multiSelect?: boolean;
  options: { label: string; description: string; preview?: string }[];
}

export function questionsOf(perm: PermRequest): AskQuestion[] | null {
  if (perm.toolName !== 'AskUserQuestion') return null;
  const raw = (perm.input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(raw)) return null;
  const questions = raw.filter(
    (q): q is AskQuestion =>
      !!q && typeof (q as AskQuestion).question === 'string' && Array.isArray((q as AskQuestion).options),
  );
  return questions.length ? questions : null;
}

export default function QuestionCard({ chatId, perm }: { chatId: string; perm: PermRequest }) {
  const questions = useMemo(() => questionsOf(perm) ?? [], [perm]);
  const answerPermission = useStore((s) => s.answerPermission);
  // question index → chosen labels. "Other" is a free-text answer, exactly as the
  // tool's own description promises the user is always offered.
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});
  const [writingOther, setWritingOther] = useState<Record<number, boolean>>({});
  const [sent, setSent] = useState(false);

  function answerFor(index: number): string {
    const custom = writingOther[index] ? other[index]?.trim() : '';
    if (custom) return custom;
    return (picked[index] ?? []).join(', ');
  }

  const answered = questions.filter((_, i) => answerFor(i)).length;
  const complete = answered === questions.length;

  function choose(index: number, label: string, multi: boolean): void {
    setWritingOther((w) => ({ ...w, [index]: false }));
    setPicked((prev) => {
      const current = prev[index] ?? [];
      if (!multi) return { ...prev, [index]: [label] };
      return {
        ...prev,
        [index]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label],
      };
    });
  }

  function submit(): void {
    const answers: Record<string, string> = {};
    questions.forEach((q, i) => {
      const value = answerFor(i);
      if (value) answers[q.question] = value;
    });
    setSent(true);
    answerPermission(chatId, perm.requestId, true, false, answers);
  }

  if (!questions.length) return null;

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-accent-foreground/30 bg-card">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="text-sm font-semibold">
          {questions.length === 1 ? 'A question for you' : `${questions.length} questions for you`}
        </span>
        <span className="text-xs text-muted-foreground">
          {answered} of {questions.length} answered
        </span>
      </div>

      <div className="space-y-5 px-4 py-4">
        {questions.map((q, i) => {
          const multi = q.multiSelect === true;
          const chosen = picked[i] ?? [];
          return (
            <div key={i} className="space-y-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <Badge variant="secondary" className="shrink-0 text-[11px] font-normal">
                  {q.header}
                </Badge>
                <p className="text-sm font-medium">{q.question}</p>
                {multi && <span className="text-xs text-muted-foreground">choose any</span>}
              </div>

              <div className="grid gap-1.5">
                {q.options.map((option) => {
                  const on = chosen.includes(option.label) && !writingOther[i];
                  return (
                    <button
                      key={option.label}
                      type="button"
                      disabled={sent}
                      onClick={() => choose(i, option.label, multi)}
                      aria-pressed={on}
                      className={cn(
                        'tap-row flex w-full items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
                        on
                          ? 'border-accent-foreground/60 bg-accent'
                          : 'border-border hover:border-accent-foreground/40 hover:bg-secondary/50',
                      )}
                    >
                      <CheckCircle
                        size={16}
                        weight={on ? 'fill' : 'regular'}
                        className={cn('mt-0.5 shrink-0', on ? 'text-primary' : 'text-muted-foreground/40')}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{option.label}</span>
                        {option.description && (
                          <span className="block text-xs text-muted-foreground">{option.description}</span>
                        )}
                        {option.preview && (
                          <pre className="mono mt-1.5 max-h-40 overflow-auto rounded-md bg-secondary/60 p-2 text-[11px] whitespace-pre-wrap text-secondary-foreground">
                            {option.preview}
                          </pre>
                        )}
                      </span>
                    </button>
                  );
                })}

                {/* The tool's own contract: "There should be no 'Other' option,
                    that will be provided automatically." This is that. */}
                {writingOther[i] ? (
                  <input
                    autoFocus
                    disabled={sent}
                    value={other[i] ?? ''}
                    onChange={(e) => setOther((o) => ({ ...o, [i]: e.target.value }))}
                    placeholder="Your own answer…"
                    className="w-full rounded-lg border border-accent-foreground/60 bg-background px-3 py-2 text-sm outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    disabled={sent}
                    onClick={() => {
                      setWritingOther((w) => ({ ...w, [i]: true }));
                      setPicked((p) => ({ ...p, [i]: [] }));
                    }}
                    className="tap-row flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-left text-sm text-muted-foreground hover:text-foreground"
                  >
                    <PencilSimple size={14} />
                    Something else
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-3 border-t border-border px-4 py-3">
        <Button size="sm" disabled={!complete || sent} onClick={submit}>
          {sent ? 'Sent' : complete ? 'Send answers' : `Answer all ${questions.length}`}
        </Button>
        <button
          type="button"
          disabled={sent}
          onClick={() => {
            setSent(true);
            answerPermission(chatId, perm.requestId, true, false, {});
          }}
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          Skip — let it decide
        </button>
      </div>
    </div>
  );
}
