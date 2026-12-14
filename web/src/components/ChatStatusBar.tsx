import { useEffect, useRef, useState } from 'react';
import { CaretDown, CaretRight, CaretUp, ChatText, Crosshair, Pulse, Robot, StopCircle, TerminalWindow, TreeStructure, Wrench } from '@phosphor-icons/react';
import { wsc } from '../ws';
import type { AgentStep, BgTask, ChatState } from '../types';

const NO_STEPS: AgentStep[] = [];
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import Robo, { roboFor } from './Robo';

/** "21:50" today, "Sat 21:50" within a week, else a date — a weekly limit resets days away. */
function resetLabel(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return time;
  if (d.getTime() - Date.now() < 6 * 86_400_000) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

/** "1m 05s" — a background task's age, from when this client first saw it. */
function age(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** Agents of any kind show in the dock; everything else (shells, monitors) only once backgrounded. */
export const isAgent = (t: BgTask) => !!t.subagentType || /agent|workflow/.test(t.type);
const showInDock = (t: BgTask) => isAgent(t) || t.background !== false;

/** Scroll the transcript to the Agent tool card that launched a task, and flash it. */
function revealCard(toolUseId: string): void {
  const el = document.querySelector<HTMLElement>(`[data-tool-use-id="${CSS.escape(toolUseId)}"]`);
  if (!el) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  el.classList.add('ring-2', 'ring-highlight');
  setTimeout(() => el.classList.remove('ring-2', 'ring-highlight'), 1600);
}

/** The agent's prompt and its last steps, newest at the bottom, following along while you read. */
function AgentFeed({ task, steps }: { task: BgTask; steps: AgentStep[] }) {
  const [fullPrompt, setFullPrompt] = useState(false);
  const ref = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [steps.length]);
  return (
    <div className="mt-1 mb-1.5 space-y-2 rounded-lg border border-border bg-background/60 p-2.5">
      {task.prompt && (
        <button
          type="button"
          onClick={() => setFullPrompt(!fullPrompt)}
          aria-expanded={fullPrompt}
          className={cn(
            'block w-full text-left text-[12px] whitespace-pre-wrap text-muted-foreground hover:text-foreground',
            !fullPrompt && 'line-clamp-3',
          )}
          title={fullPrompt ? 'Show less' : 'Show the whole prompt'}
        >
          <span className="font-medium text-foreground">Asked: </span>
          {task.prompt}
        </button>
      )}
      {steps.length === 0 ? (
        <div className="text-[12px] text-muted-foreground">No steps yet — its first tool call shows up here.</div>
      ) : (
        <ol
          ref={ref}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          aria-label={`Recent steps of ${task.description || 'the agent'}`}
          className="max-h-[min(40vh,18rem)] space-y-1 overflow-y-auto overscroll-contain"
        >
          {steps.map((s, i) => (
            <li key={i} className="flex min-w-0 items-start gap-2 text-[12px] leading-snug">
              {s.kind === 'tool' ? (
                <>
                  <Wrench size={12} className="mt-0.5 shrink-0 text-muted-foreground" />
                  <span className="shrink-0 font-medium text-foreground">{s.name}</span>
                  <span className="mono min-w-0 truncate text-[11.5px] text-muted-foreground">{s.text}</span>
                </>
              ) : (
                <>
                  <ChatText size={12} className="mt-0.5 shrink-0 text-primary" />
                  <span className="min-w-0 text-secondary-foreground">{s.text}</span>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function TaskRow({ chatId, task, now, steps, open, onToggle }: { chatId: string; task: BgTask; now: number; steps: AgentStep[]; open: boolean; onToggle: () => void }) {
  const [stopping, setStopping] = useState(false);
  const agent = isAgent(task);
  const Icon = agent ? Robot : task.type === 'local_bash' ? TerminalWindow : Pulse;
  const last = steps[steps.length - 1];
  const activity = task.activity ?? (last ? (last.kind === 'tool' ? `${last.name} ${last.text}` : last.text) : undefined);
  return (
    <div>
      <div className="flex items-center gap-1.5 py-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          disabled={!agent}
          className="tap-row -mx-1 flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left disabled:cursor-default"
        >
          {agent && task.toolUseId ? (
            <Robo kind={roboFor(task.toolUseId)} size={22} mood="thinking" className="shrink-0" />
          ) : (
            <span className="relative grid size-5 shrink-0 place-items-center rounded-md bg-primary/12 text-primary">
              <Icon size={13} weight="fill" />
              <span aria-hidden className="pulse-dot absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-highlight" />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-1.5">
              <span className="truncate text-[12.5px] text-foreground">{task.description || task.subagentType || task.type}</span>
              {task.subagentType && <span className="shrink-0 text-[11px] text-muted-foreground">{task.subagentType}</span>}
              {agent && task.background && <span className="shrink-0 rounded-sm bg-secondary px-1 text-[10px] text-muted-foreground">background</span>}
            </span>
            {activity && <span className="block truncate text-[11px] text-muted-foreground">{activity}</span>}
          </span>
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {task.toolUses ? `${task.toolUses} tools · ` : ''}
            {age(now - task.seenAt)}
          </span>
          {agent && <CaretRight size={12} className={cn('shrink-0 text-muted-foreground transition-transform duration-[var(--motion-fast)]', open && 'rotate-90')} />}
        </button>
        {task.toolUseId && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-xs" className="touch:size-8" aria-label="Show its card in the chat" onClick={() => revealCard(task.toolUseId!)}>
                <Crosshair size={14} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Show its card in the chat</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="touch:size-8 hover:text-destructive"
              disabled={stopping}
              aria-label={`Stop ${task.description || 'task'}`}
              onClick={() => {
                setStopping(true);
                wsc.send({ type: 'chat.stop_task', chatId, taskId: task.taskId });
                // a task that will not stop must not leave its button disabled for good
                setTimeout(() => setStopping(false), 10_000);
              }}
            >
              <StopCircle size={15} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Stop this one only — the chat keeps going</TooltipContent>
        </Tooltip>
      </div>
      {open && agent && <AgentFeed task={task} steps={steps} />}
    </div>
  );
}

/**
 * Above the composer: what is running in the background (subagents, shells — each
 * stoppable on its own), how full the context window is, and how close the usage
 * limit is. Renders nothing when there is nothing to say.
 */
export default function ChatStatusBar({ chat }: { chat: ChatState }) {
  const tasks = (chat.bgTasks ?? []).filter(showInDock);
  const [open, setOpen] = useState(true);
  /** the one task whose feed is open — one at a time keeps the dock from eating the chat */
  const [openTask, setOpenTask] = useState<string | null>(null);
  const now = useNow(tasks.length > 0);
  const agents = tasks.filter(isAgent).length;
  const others = tasks.length - agents;
  const pct = chat.context?.percentage;
  const limit = chat.rateLimit;
  const limitPct = typeof limit?.utilization === 'number' ? Math.round(limit.utilization * (limit.utilization <= 1 ? 100 : 1)) : null;
  // a limit whose reset time has passed (a reopened chat's old row) is history
  const showLimit =
    limit && (limit.status === 'allowed_warning' || limit.status === 'rejected') && !(limit.resetsAt && limit.resetsAt * 1000 < Date.now());
  if (!tasks.length && typeof pct !== 'number' && !showLimit) return null;

  return (
    <div className="mb-2">
      {tasks.length > 0 && (
        // The running-agents dock: part of the composer's footer, so it stays put at the
        // bottom of the chat while the transcript scrolls above it.
        <section aria-label="Running agents" className="agent-dock mb-1.5 rounded-xl border border-border bg-card/85 px-2.5 py-1 shadow-sm backdrop-blur-md">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className="flex w-full items-center gap-1.5 py-0.5 text-left text-[12px] text-muted-foreground hover:text-foreground"
            aria-expanded={open}
          >
            <TreeStructure size={13} className="shrink-0 text-primary" />
            <span className="flex-1" role="status">
              {[agents && `${agents} agent${agents > 1 ? 's' : ''}`, others && `${others} background task${others > 1 ? 's' : ''}`]
                .filter(Boolean)
                .join(' · ')}{' '}
              running
            </span>
            {open ? <CaretDown size={12} /> : <CaretUp size={12} />}
          </button>
          {open && (
            <div className="max-h-[min(55vh,26rem)] divide-y divide-border overflow-y-auto overscroll-contain">
              {tasks.map((t) => (
                <TaskRow
                  key={t.taskId}
                  chatId={chat.chatId}
                  task={t}
                  now={now}
                  steps={(t.toolUseId && chat.agentFeed?.[t.toolUseId]) || NO_STEPS}
                  open={openTask === t.taskId}
                  onToggle={() => setOpenTask(openTask === t.taskId ? null : t.taskId)}
                />
              ))}
            </div>
          )}
        </section>
      )}
      {(typeof pct === 'number' || showLimit) && (
        <div className="flex items-center justify-end gap-3 text-[11px] text-muted-foreground">
          {showLimit && (
            <span className={cn(limit!.status === 'rejected' && 'text-destructive', limit!.status === 'allowed_warning' && 'text-highlight')}>
              {limit!.status === 'rejected' ? 'Usage limit reached' : `Usage ${limitPct ?? '—'}%`}
              {limit!.type ? ` of ${limit!.type.replace(/_/g, ' ')} limit` : ''}
              {limit!.resetsAt ? ` · resets ${resetLabel(limit!.resetsAt)}` : ''}
            </span>
          )}
          {typeof pct === 'number' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className={cn('flex items-center gap-1.5', pct >= 80 && 'text-highlight')}>
                  <span className="relative h-1 w-14 overflow-hidden rounded-full bg-secondary">
                    <span
                      className={cn('absolute inset-y-0 left-0 rounded-full', pct >= 80 ? 'bg-highlight' : 'bg-primary/70')}
                      style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                    />
                  </span>
                  context {Math.round(pct)}%
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {chat.context?.totalTokens != null && chat.context?.maxTokens != null
                  ? `${Math.round(chat.context.totalTokens / 1000)}k of ${Math.round(chat.context.maxTokens / 1000)}k tokens in context`
                  : 'Context window use'}
                {pct >= 80 ? ' — Claude will compact soon' : ''}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      )}
    </div>
  );
}
