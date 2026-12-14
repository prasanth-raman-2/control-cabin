import { useMemo, useState } from 'react';
import { CaretDown, CaretUp, CheckCircle, Circle, CircleNotch } from '@phosphor-icons/react';
import type { ChatItem } from '../types';
import { cn } from '@/lib/utils';

type Step = { text: string; status: 'pending' | 'in_progress' | 'completed' };

/**
 * Claude's own plan for the current piece of work, from its todo tools: the latest
 * TodoWrite list wins; TaskCreate / TaskUpdate (what newer CLIs use) build the same
 * list step by step. Null when the chat has no plan.
 */
export function planSteps(items: ChatItem[]): Step[] | null {
  let todos: Step[] | null = null;
  const tasks = new Map<string, Step>();
  let seq = 0;
  for (const it of items) {
    if (it.kind !== 'tool_use') continue;
    const input = (it.input ?? {}) as Record<string, any>;
    if (it.name === 'TodoWrite' && Array.isArray(input.todos)) {
      todos = input.todos.map((t: any) => ({
        text: String(t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content ?? ''),
        status: t.status === 'completed' || t.status === 'in_progress' ? t.status : 'pending',
      }));
    } else if (it.name === 'TaskCreate') {
      seq += 1;
      // the result reads "Task #3 created…"; fall back to creation order
      const id = String(it.result?.match(/#(\d+)/)?.[1] ?? seq);
      tasks.set(id, { text: String(input.subject ?? input.description ?? 'task'), status: 'pending' });
    } else if (it.name === 'TaskUpdate' && input.taskId != null) {
      const id = String(input.taskId).replace(/^#/, '');
      const t = tasks.get(id);
      if (!t) continue;
      if (input.status === 'deleted') tasks.delete(id);
      else
        tasks.set(id, {
          text: String(input.status === 'in_progress' && input.activeForm ? input.activeForm : input.subject ?? t.text),
          status: input.status === 'completed' || input.status === 'in_progress' || input.status === 'pending' ? input.status : t.status,
        });
    }
  }
  const steps = tasks.size ? [...tasks.values()] : todos;
  return steps && steps.length ? steps : null;
}

/** Above the composer: the plan, collapsed to "3 of 7 done" until opened. */
export default function TaskChecklist({ items, running }: { items: ChatItem[]; running: boolean }) {
  const steps = useMemo(() => planSteps(items), [items]);
  const [open, setOpen] = useState(false);
  if (!steps) return null;
  const done = steps.filter((s) => s.status === 'completed').length;
  // a finished plan on an idle chat is history, not status
  if (done === steps.length && !running) return null;
  const current = steps.find((s) => s.status === 'in_progress');
  return (
    <div className="mb-1.5 rounded-lg border border-border bg-card px-2.5 py-1">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 py-0.5 text-left text-[12px] text-muted-foreground hover:text-foreground"
      >
        <CheckCircle size={13} className="shrink-0 text-primary" />
        <span className="shrink-0">
          Plan · {done} of {steps.length} done
        </span>
        {current && !open && <span className="min-w-0 flex-1 truncate text-foreground">— {current.text}</span>}
        {(!current || open) && <span className="flex-1" />}
        {open ? <CaretDown size={12} /> : <CaretUp size={12} />}
      </button>
      {open && (
        <ol className="max-h-48 space-y-0.5 overflow-y-auto pb-1">
          {steps.map((s, i) => (
            <li key={i} className="flex items-start gap-2 text-[12.5px]">
              {s.status === 'completed' ? (
                <CheckCircle size={14} weight="fill" className="mt-0.5 shrink-0 text-primary" />
              ) : s.status === 'in_progress' ? (
                <CircleNotch size={14} className="mt-0.5 shrink-0 animate-spin text-highlight" />
              ) : (
                <Circle size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
              )}
              <span className={cn(s.status === 'completed' && 'text-muted-foreground line-through', s.status === 'in_progress' && 'text-foreground')}>
                {s.text}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
