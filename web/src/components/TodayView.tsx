import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowClockwise, ArrowsClockwise, ArrowSquareOut, Brain, CalendarBlank, CaretDown, CaretLeft, CaretRight, CaretUp, ChatCircleDots,
  CheckCircle, Circle, CloudCheck, FileText, Flame, GearSix, ListBullets, Newspaper, NotePencil, PaperPlaneTilt, Play, Plus, Repeat as RepeatIcon,
  Shuffle, Sparkle, SquaresFour, Star, Target, ThumbsDown, ThumbsUp, Trash, TreeStructure, Trophy, WarningCircle, X,
} from '@phosphor-icons/react';
import { useStore } from '../store';
import EmptyState from './EmptyState';
import BriefArt, { briefStyle } from './BriefArt';
import { useAppearance } from '@/lib/appearance';
import { Textarea } from '@/components/ui/textarea';
import { briefIcon } from '@/lib/briefIcons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { BriefingItem, CalEvent, Repeat, SectionName, Todo } from '../types';

/**
 * Today — the morning page.
 *
 * This IS the briefing. It used to be a dialog over the app, which made it an
 * interruption: a modal is interruption-shaped, so the quest could only be a
 * sentence and the news could only be a list. Given the whole page, the quest
 * carries its steps, the news gets a grid, and nothing has to be cramped.
 *
 * Section order and visibility come from the settings page, so the page is the
 * user's rather than mine.
 */

const REPEAT_LABEL: Record<Repeat, string> = { none: 'Does not repeat', daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week' };

const ROW_ACTION =
  'hover-actions grid size-8 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-[var(--motion-fast)] ease-[var(--motion-ease)] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 touch:size-10 touch:opacity-100';

export function todayISO(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Parse ISO as *local* — `new Date('2026-09-04')` is UTC midnight and shows the wrong weekday west of it. */
function local(iso: string): Date {
  const [d, t] = iso.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [hh = 0, mm = 0] = (t ?? '').split(':').map(Number);
  return new Date(y, m - 1, day, hh, mm);
}

function dueLabel(due: string | null): { text: string; overdue: boolean } | null {
  if (!due) return null;
  const today = todayISO();
  if (due < today) return { text: `overdue · ${due}`, overdue: true };
  if (due === today) return { text: 'today', overdue: false };
  if (due === todayISO(1)) return { text: 'tomorrow', overdue: false };
  return { text: due, overdue: false };
}

function dayHeading(iso: string): string {
  const d = iso.slice(0, 10);
  if (d === todayISO()) return 'Today';
  if (d === todayISO(1)) return 'Tomorrow';
  return local(d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function timeRange(e: CalEvent): string {
  if (e.all_day) return 'all day';
  const fmt = (iso: string) => local(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return e.end ? `${fmt(e.start)} – ${fmt(e.end)}` : fmt(e.start);
}

function subscribed(e: CalEvent): boolean {
  return e.source !== 'local';
}

/** The title's slug: shared by the briefing's `tech:…`, the archive's `news:…` and the saved list. */
export function itemSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60);
}
export function itemKey(kind: string, title: string): string {
  return `${kind}:${itemSlug(title)}`;
}

/** `todayISO()` is a snapshot; a tab left open overnight kept calling yesterday "today". */
function useToday(): string {
  const [day, setDay] = useState(todayISO);
  useEffect(() => {
    const midnight = new Date();
    midnight.setHours(24, 0, 5, 0);
    const t = setTimeout(() => setDay(todayISO()), midnight.getTime() - Date.now());
    return () => clearTimeout(t);
  }, [day]);
  return day;
}

export function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cn(
        'tap-row inline-flex h-8 items-center gap-1 rounded-full border px-3 text-xs transition-colors touch:h-10',
        on ? 'border-accent-foreground/60 bg-accent text-accent-foreground' : 'border-border text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** Today's completion, drawn from real todos — 0% is honest, not hidden. */
export function Ring({ pct, size = 56 }: { pct: number; size?: number }) {
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative inline-grid place-items-center" style={{ width: size, height: size }} role="img" aria-label={`${pct}% of today's todos done`}>
      <svg viewBox="0 0 36 36" className="absolute -rotate-90" style={{ width: size, height: size }}>
        <circle cx="18" cy="18" r={r} fill="none" strokeWidth="2.5" className="stroke-border" />
        <circle
          cx="18" cy="18" r={r} fill="none" strokeWidth="2.5" strokeLinecap="round"
          className="brief-ring transition-[stroke-dashoffset] duration-700"
          strokeDasharray={c} strokeDashoffset={c - (c * pct) / 100}
        />
      </svg>
      <span className="mono text-xs font-semibold tabular-nums">{pct}</span>
    </span>
  );
}

type TodayTab = 'briefing' | 'plan';

export default function TodayView() {
  const todos = useStore((s) => s.todos);
  const calEvents = useStore((s) => s.calEvents);
  const state = useStore((s) => s.briefing);
  const prefs = useStore((s) => s.briefingPrefs);
  const loadPlanner = useStore((s) => s.loadPlanner);
  const addTodo = useStore((s) => s.addTodo);
  const addEvent = useStore((s) => s.addEvent);
  const removeEvent = useStore((s) => s.removeEvent);
  const setView = useStore((s) => s.setView);
  const markBriefingSeen = useStore((s) => s.markBriefingSeen);
  const regenerate = useStore((s) => s.regenerateBriefing);
  const plannerError = useStore((s) => s.plannerError);
  const clearPlannerError = useStore((s) => s.clearPlannerError);
  const calendarFeeds = useStore((s) => s.calendarFeeds);
  const syncingCalendars = useStore((s) => s.syncingCalendars);
  const refreshCalendars = useStore((s) => s.refreshCalendars);

  const today = useToday();
  const { resolved } = useAppearance();
  const b = state?.briefing;
  const unread = useStore((s) => s.briefingUnread);
  const briefingBusy = state?.status === 'generating' || state?.status === 'regenerating';

  useEffect(() => {
    void loadPlanner();
  }, [loadPlanner]);

  // Two sections, not one long scroll: the briefing's narrative (quest, news,
  // learn, reflect) is a *read*; todos and the calendar are a *worklist*. They
  // used to be crammed onto one page (todos/calendar) plus a separate modal
  // (everything else) — now it is one page, one switch.
  const [tab, setTab] = useState<TodayTab>(() => (localStorage.getItem('cc.todayTab') as TodayTab) || 'briefing');
  useEffect(() => {
    localStorage.setItem('cc.todayTab', tab);
  }, [tab]);
  // Landing on the Briefing tab with a ready briefing IS reading it — same
  // bookkeeping the modal used to do on open, now keyed to the tab instead.
  useEffect(() => {
    if (tab === 'briefing' && state?.status === 'ready') markBriefingSeen();
  }, [tab, state?.status, state?.date, markBriefingSeen]);

  const [calMode, setCalMode] = useState<'list' | 'month'>(() => (localStorage.getItem('cc.calMode') as 'month') || 'list');
  useEffect(() => {
    localStorage.setItem('cc.calMode', calMode);
  }, [calMode]);
  const [pickedDay, setPickedDay] = useState(today);

  const open = todos.filter((t) => !t.done && !t.step_of);
  const done = todos.filter((t) => t.done && !t.step_of);
  const upcoming = useMemo(() => {
    const groups = new Map<string, CalEvent[]>();
    for (const e of calEvents.filter((e) => (e.end ?? e.start).slice(0, 10) >= today)) {
      const key = e.start.slice(0, 10);
      groups.set(key, [...(groups.get(key) ?? []), e]);
    }
    return [...groups.entries()].sort(([a], [c]) => a.localeCompare(c));
  }, [calEvents, today]);

  const stats = useMemo(() => {
    const dueToday = todos.filter((t) => !t.step_of && t.due && t.due <= today);
    const doneToday = todos.filter((t) => t.done && t.done_at && new Date(t.done_at).toISOString().slice(0, 10) === today);
    return {
      done: doneToday.length,
      habits: todos.filter((t) => t.repeat !== 'none' && !t.done).length,
      open: open.length,
      pct: dueToday.length ? Math.round((dueToday.filter((t) => t.done).length / dueToday.length) * 100) : doneToday.length ? 100 : 0,
    };
  }, [todos, today, open.length]);

  const heading = local(today).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="h-full overflow-y-auto" data-brief={b?.theme ?? 'forest'} style={briefStyle(b, prefs, resolved === 'light')}>
      {/* ---------- the morning, at full width ---------- */}
      <header className="brief-bg relative overflow-hidden">
        <div className="brief-dot brief-sheen pointer-events-none absolute -top-24 -right-16 size-72 rounded-full opacity-20 blur-3xl" aria-hidden />
        {b?.art && (
          <BriefArt
            art={b.art}
            className="pointer-events-none absolute inset-y-0 right-0 h-full w-[min(48%,640px)] opacity-90 [mask-image:linear-gradient(to_right,transparent,black_40%)]"
          />
        )}
        <div className="relative mx-auto max-w-6xl px-4 pt-8 pb-7 sm:px-6">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[11px] tracking-wide text-muted-foreground uppercase">
                {heading}
                {b?.mood && <span className="brief-accent ml-2 normal-case tracking-normal">· {b.mood}</span>}
              </div>
              <h1 className="serif mt-0.5 text-3xl font-semibold text-balance sm:text-4xl">{b?.title ?? 'Today'}</h1>
              {b?.headline && <p className="brief-accent serif mt-1 text-lg text-balance italic sm:text-xl">{b.headline}</p>}
              {b?.greeting && <p className="mt-2 max-w-prose text-[15px] text-foreground/90">{b.greeting}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Ring pct={stats.pct} />
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => void regenerate()}
                disabled={briefingBusy || !b}
                aria-label="Regenerate the briefing"
                title="Regenerate — searches the web again"
              >
                <ArrowClockwise size={16} className={briefingBusy ? 'animate-spin' : undefined} />
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={() => setView('briefing')} aria-label="Briefing and calendar settings" title="Settings">
                <GearSix size={16} />
              </Button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
            <Stat icon={<CheckCircle size={13} weight="fill" />} label="done today" value={stats.done} />
            <Stat icon={<Flame size={13} weight="fill" />} label="habits live" value={stats.habits} />
            <Stat icon={<Trophy size={13} weight="fill" />} label="still open" value={stats.open} />
            {(state?.streak ?? 0) > 0 && <span className="brief-accent font-medium">{state?.streak}-day quest streak</span>}
            <ProgressPanel compact />
          </div>
        </div>

        {/* The switch itself — the one control that replaces both the old
            "Open the briefing" button and the wall of content that used to
            follow it unconditionally. */}
        <div className="relative mx-auto flex max-w-6xl gap-1 px-4 sm:px-6" role="tablist" aria-label="Today sections">
          {(
            [
              ['briefing', 'Briefing', unread],
              ['plan', 'Focus, todos & calendar', false],
            ] as const
          ).map(([id, label, dot]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                'relative rounded-t-lg px-4 py-2.5 text-sm font-medium transition-colors',
                tab === id ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
              {dot && <span className="brief-dot ml-1.5 inline-block size-1.5 rounded-full align-middle" aria-hidden />}
            </button>
          ))}
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 py-6 safe-b sm:px-6">
        {plannerError && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-border bg-secondary/50 px-4 py-3 text-sm">
            <WarningCircle size={16} className="mt-0.5 shrink-0 text-highlight" />
            <span className="flex-1 text-muted-foreground">That change did not save — {plannerError}</span>
            <button onClick={clearPlannerError} className="text-xs text-muted-foreground hover:text-foreground">Dismiss</button>
          </div>
        )}

        {tab === 'briefing' ? (
          <div className="space-y-6">
            <BriefingNotice state={state} />
            <ChatStarterPanel />
            <QuestPanel />
            <SteerPanel />
            <YesterdayPanel />
            <LearnPanel />
            {b?.tech && b.tech.length > 0 && <NewsPanel kind="tech" title="In tech" items={b.tech} />}
            {b?.world && b.world.length > 0 && <NewsPanel kind="world" title="In the world" items={b.world} />}
            <ReflectPanel />
            <ProgressPanel />
          </div>
        ) : (
          <div className="space-y-6">
            <FocusPanel />
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="min-w-0 space-y-6">
                <TodoPanel todos={todos} open={open} done={done} onAdd={addTodo} />
              </div>
              <div className="min-w-0 space-y-6">
                <CalendarPanel
                  upcoming={upcoming}
                  calEvents={calEvents}
                  today={today}
                  mode={calMode}
                  setMode={setCalMode}
                  picked={pickedDay}
                  onPick={setPickedDay}
                  feeds={calendarFeeds}
                  syncing={syncingCalendars}
                  onRefresh={refreshCalendars}
                  onAdd={addEvent}
                  onRemove={removeEvent}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function Stat({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="brief-accent">{icon}</span>
      <span className="font-medium text-foreground tabular-nums">{value}</span>
      {label}
    </span>
  );
}

export function Panel({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      {title && (
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="flex-1 text-sm font-semibold">{title}</h2>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function BriefingNotice({ state }: { state: ReturnType<typeof useStore.getState>['briefing'] }) {
  const collecting = useStore((s) => !!s.newsStatus?.running);
  if (!state) return null;
  const busy = state.status === 'generating' || state.status === 'regenerating';
  if (busy) {
    return (
      <div className="mb-6 space-y-2 rounded-xl border border-border bg-secondary/40 p-4">
        <p className="text-sm text-muted-foreground">
          {collecting
            ? 'The news collector is still running; the briefing is written from its file the moment it finishes.'
            : state.status === 'regenerating'
              ? 'Rewriting — what is below stays until the new one is ready.'
              : 'Being written now. Give it a minute or two.'}
        </p>
        {!state.briefing && (
          <div className="space-y-2 pt-1">
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        )}
      </div>
    );
  }
  if (state.status === 'scheduled') {
    return (
      <p className="mb-6 rounded-xl border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
        Today's is written at {String(state.scheduledHour ?? 6).padStart(2, '0')}:00.{state.briefing ? " Until then, here is yesterday's." : ''}
      </p>
    );
  }
  if (state.error) {
    return (
      <p className="mb-6 rounded-xl border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
        {state.briefing ? 'The last rewrite did not finish' : "Today's briefing could not be written"} — {state.error}
      </p>
    );
  }
  return null;
}

/**
 * The quest, with its steps as real todos you can tick.
 *
 * Three plain states — not started, in progress, done — and one verb per
 * state on the button. "Start" says what it will do (put the steps in the
 * todo list); ticking the last step finishes the quest on its own; "Pick
 * another" swaps to one of the alternatives the model offered, and what you
 * passed on is remembered so tomorrow does not propose it again.
 */
export function QuestPanel() {
  const state = useStore((s) => s.briefing);
  const todos = useStore((s) => s.todos);
  const setQuest = useStore((s) => s.setQuest);
  const swapQuest = useStore((s) => s.swapQuest);
  const openFile = useStore((s) => s.openFile);
  const discussItem = useStore((s) => s.discussBriefingItem);
  const startChat = useStore((s) => s.startChat);
  const setActiveChat = useStore((s) => s.setActiveChat);
  const setView = useStore((s) => s.setView);
  const setBriefingOpen = useStore((s) => s.setBriefingOpen);
  const toast = useStore((s) => s.toast);
  const [showAlts, setShowAlts] = useState(false);
  const b = state?.briefing;
  const q = b?.quest;
  const quest = state?.quest ?? null;
  const questDone = !!quest?.done_at;
  const accepted = !!quest?.accepted_at;
  const link = state?.links?.['quest'];

  // once started, the steps ARE todos — show the live rows, not the model's copy
  const parent = q ? todos.find((t) => t.source === 'briefing' && t.text === q.title && !t.step_of) : undefined;
  const liveSteps = parent ? todos.filter((t) => t.step_of === parent.id) : [];
  const stepsDone = liveSteps.filter((t) => t.done).length;
  const pct = liveSteps.length ? Math.round((stepsDone / liveSteps.length) * 100) : 0;

  // Ticking the last step IS finishing the quest. Only on the way up: undoing
  // the quest by hand while every step stays ticked must not re-finish it.
  const prevDone = useRef(stepsDone);
  useEffect(() => {
    const rising = stepsDone > prevDone.current;
    prevDone.current = stepsDone;
    if (rising && accepted && !questDone && liveSteps.length > 0 && stepsDone === liveSteps.length) {
      void setQuest({ done: true });
      toast('Quest finished — every step ticked');
    }
  }, [stepsDone, liveSteps.length, accepted, questDone, setQuest, toast]);
  useEffect(() => setShowAlts(false), [q?.title, state?.date]);

  if (!b || !q) return null;
  const Icon = briefIcon(q.icon, Trophy);
  const alternatives = q.alternatives ?? [];
  const stepCount = liveSteps.length || (q.steps?.length ?? 0);
  const stage = questDone ? 'done' : accepted ? 'in progress' : 'not started';

  return (
    <Panel>
      <div className="brief-border brief-bg border-l-2 p-5">
        <div className="flex items-start gap-3">
          <span className="brief-accent mt-0.5 shrink-0"><Icon size={26} weight="duotone" /></span>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              Today's quest{q.minutes ? ` · about ${q.minutes} min` : ''} · {stage}
            </div>
            <h2 className={cn('serif text-xl font-semibold text-balance', questDone && 'text-muted-foreground line-through')}>{q.title}</h2>
            {q.why && <p className="mt-1 text-[15px] text-foreground/90">{q.why}</p>}
            {b.nudge && b.nudge !== q.title && <p className="mt-1 text-sm text-muted-foreground">{b.nudge}</p>}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Button
              size="sm"
              variant={questDone ? 'secondary' : 'default'}
              onClick={() => {
                if (questDone) void setQuest({ done: false });
                else if (accepted) void setQuest({ done: true });
                else void setQuest({ accepted: true });
              }}
            >
              {questDone ? (
                <><CheckCircle size={14} weight="fill" /> Done</>
              ) : accepted ? (
                <><CheckCircle size={14} /> Finish quest</>
              ) : (
                <><Play size={14} weight="fill" /> Start quest</>
              )}
            </Button>
            <span className="text-right text-[11px] text-muted-foreground">
              {questDone
                ? 'tap to undo'
                : accepted
                  ? `${stepsDone} of ${liveSteps.length} steps`
                  : stepCount
                    ? `adds ${stepCount} step${stepCount === 1 ? '' : 's'} to your todos`
                    : 'marks it as taken up'}
            </span>
          </div>
        </div>

        {/* before starting: the model's plan. after: the real todos. */}
        {stepCount > 0 && (
          <div className="mt-4">
            {liveSteps.length > 0 && (
              <div className="mb-2 flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
                  <div className="brief-dot h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%` }} />
                </div>
                <span className="mono text-[11px] text-muted-foreground tabular-nums">{stepsDone}/{liveSteps.length}</span>
              </div>
            )}
            <ul className="space-y-0.5">
              {liveSteps.length > 0
                ? liveSteps.map((t) => (
                    <li key={t.id} className="group/step flex items-start gap-1">
                      <ul className="min-w-0 flex-1"><TodoRow todo={t} compact /></ul>
                      {!t.done && (
                        <button
                          onClick={() => startChat(`I am on a step of today's quest "${q.title}":\n\n**${t.text}**\n\nHelp me do this step now — start with the first concrete action.`)}
                          className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/step:opacity-100 hover:text-foreground focus-visible:opacity-100 touch:opacity-100"
                          aria-label={`Do "${t.text}" in a chat`}
                          title="Do this step in a chat"
                        >
                          <ChatCircleDots size={14} />
                        </button>
                      )}
                    </li>
                  ))
                : q.steps!.map((st, i) => (
                    <li key={i} className="flex items-baseline gap-2 py-1 text-sm text-muted-foreground">
                      <span className="mono text-[11px]">{i + 1}.</span>
                      <span className="flex-1">{st.text}</span>
                      {st.minutes && <span className="mono text-[11px]">{st.minutes}m</span>}
                    </li>
                  ))}
            </ul>
            {!accepted && !questDone && <p className="mt-2 text-[11px] text-muted-foreground">Start the quest to put these in your todo list, one tick each.</p>}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-1">
          {q.path && (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" onClick={() => void openFile(q.path!)}>
              <FileText size={13} /> {q.path.split('/').pop()}
            </Button>
          )}
          <Button
            variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground"
            onClick={() => {
              if (link) {
                setActiveChat(link);
              } else {
                discussItem('quest', `From today's briefing — the quest is:\n\n**${q.title}**\n${q.why ?? ''}\n${b.nudge ?? ''}\n\nHelp me get started on it.`);
              }
              setView('chat');
              setBriefingOpen(false);
            }}
          >
            <ChatCircleDots size={13} /> {link ? 'Open chat' : 'Discuss'}
          </Button>
          {!accepted && !questDone && alternatives.length > 0 && (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" onClick={() => setShowAlts((v) => !v)} aria-expanded={showAlts}>
              <Shuffle size={13} /> {showAlts ? 'Keep this one' : 'Pick another'}
            </Button>
          )}
          {accepted && !questDone && (
            <Button
              variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => void setQuest({ accepted: false })}
              title="Takes the untouched steps back out of your todos"
            >
              Put it back
            </Button>
          )}
        </div>

        {showAlts && alternatives.length > 0 && (
          <ul className="mt-3 space-y-1.5 border-t border-border/60 pt-3">
            {alternatives.map((a) => {
              const AltIcon = briefIcon(a.icon, Target);
              return (
                <li key={a.title} className="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5">
                  <span className="brief-accent mt-0.5 shrink-0"><AltIcon size={18} weight="duotone" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">
                      {a.title}
                      {a.minutes ? <span className="ml-2 text-[11px] font-normal text-muted-foreground">about {a.minutes} min</span> : null}
                    </div>
                    {a.why && <p className="text-xs text-muted-foreground">{a.why}</p>}
                    {(a.steps?.length ?? 0) > 0 && <p className="text-[11px] text-muted-foreground">{a.steps!.length} steps</p>}
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => void swapQuest(a.title)}>Switch</Button>
                </li>
              );
            })}
            <li className="text-[11px] text-muted-foreground">Switching remembers what you passed on, so tomorrow does not propose it again.</li>
          </ul>
        )}
      </div>
    </Panel>
  );
}

/**
 * "Tell the briefing": a standing instruction it reads every morning from now
 * on. The channel that was missing — a chat never reaches the briefing, and a
 * settings field is not where "I have moved on from X" goes.
 */
export function SteerPanel() {
  const state = useStore((s) => s.briefing);
  const addNote = useStore((s) => s.addBriefingNote);
  const removeNote = useStore((s) => s.removeBriefingNote);
  const [text, setText] = useState('');
  const notes = state?.notes ?? [];
  if (!state) return null;
  const SHOW = 4;
  return (
    <Panel>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t) return;
          void addNote(t);
          setText('');
        }}
        className="flex items-center gap-2 px-4 py-3 sm:px-5"
      >
        <NotePencil size={18} className="brief-accent shrink-0" />
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Tell the briefing something for good — “I have moved on from Kotlin”, “more on Rust”, “no politics this month”"
          aria-label="Tell the briefing"
          className="flex-1"
        />
        <Button type="submit" size="sm" disabled={!text.trim()}>Tell it</Button>
      </form>
      {notes.length > 0 && (
        <ul className="flex flex-wrap items-center gap-1.5 border-t border-border px-4 py-2.5 sm:px-5">
          {notes.slice(0, SHOW).map((n) => (
            <li key={n.id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-secondary/60 py-1 pr-1 pl-3 text-xs" title={`told on ${n.date}`}>
              <span className="truncate">{n.text}</span>
              <button
                onClick={() => void removeNote(n.id)}
                aria-label={`Forget "${n.text}"`}
                className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-destructive touch:size-8"
              >
                <X size={11} />
              </button>
            </li>
          ))}
          {notes.length > SHOW && <li className="text-[11px] text-muted-foreground">+{notes.length - SHOW} more in settings</li>}
        </ul>
      )}
    </Panel>
  );
}

/**
 * The claude.ai-homepage move, personalized: a greeting, a few starter
 * prompts grounded in the actual day (an open todo, the quest, a tech item —
 * never generic), and a box to type your own. Clicking a chip or submitting
 * the box opens a brand-new chat with that as the first message.
 */
export function ChatStarterPanel() {
  const state = useStore((s) => s.briefing);
  const startChat = useStore((s) => s.startChat);
  const [draft, setDraft] = useState('');
  const b = state?.briefing;
  const suggestions = b?.suggestions ?? [];

  function submit(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    setDraft('');
    startChat(trimmed);
  }

  return (
    <Panel>
      <div className="px-4 py-5 sm:px-6">
        <h2 className="serif text-xl font-semibold text-balance sm:text-2xl">What are we building today?</h2>
        {suggestions.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {suggestions.map((sg, i) => {
              const Icon = briefIcon(sg.icon, Sparkle);
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => submit(sg.prompt)}
                  className="tap-row inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-sm transition-colors hover:border-accent-foreground/50 hover:bg-accent hover:text-accent-foreground"
                >
                  <Icon size={14} weight="duotone" className="brief-accent" />
                  {sg.title}
                </button>
              );
            })}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(draft);
          }}
          className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-background px-3 py-1.5 focus-within:border-ring"
        >
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Or ask about anything else"
            className="border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
          />
          <Button type="submit" size="sm" disabled={!draft.trim()}>
            <PaperPlaneTilt size={14} /> Start
          </Button>
        </form>
      </div>
    </Panel>
  );
}

export function FocusPanel() {
  const state = useStore((s) => s.briefing);
  const todos = useStore((s) => s.todos);
  const b = state?.briefing;

  const focusTodos = useMemo(() => {
    const picked = (b?.focus.todoIds ?? []).map((id) => todos.find((t) => t.id === id)).filter((t): t is Todo => !!t);
    if (picked.length) return picked;
    const today = todayISO();
    return todos.filter((t) => !t.done && !t.step_of && t.due && t.due <= today).slice(0, 3);
  }, [todos, b]);
  const focusText = (b?.focus.todos ?? []).filter((t) => !focusTodos.some((x) => x.text === t));
  if (!b || (!focusTodos.length && !focusText.length && !b.focus.events.length)) return null;

  return (
    <Panel title="Focus">
      <div className="px-4 py-3">
        {b.focus.events.length > 0 && (
          <ul className="mono mb-2 space-y-0.5 text-sm">
            {b.focus.events.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}
        {focusTodos.length > 0 && <ul>{focusTodos.map((t) => <TodoRow key={t.id} todo={t} compact />)}</ul>}
        {focusText.length > 0 && (
          <ul className="space-y-0.5 text-sm text-muted-foreground">
            {focusText.map((t, i) => <li key={i}>· {t}</li>)}
          </ul>
        )}
        {b.focus.note && <p className="mt-1 text-sm text-muted-foreground">{b.focus.note}</p>}
        {b.followUp && <p className="mt-2 text-sm text-muted-foreground italic">{b.followUp}</p>}
      </div>
    </Panel>
  );
}

/**
 * News as cards: the icon carries the read toggle, "why" carries the weight.
 *
 * With the collector's file behind it, the model's picks come first in full
 * and the rest of the day sits behind one fold as a compact list — fifty items
 * a half is a page, not a briefing. Without picks, a plain list with a fold
 * past eight.
 */
export function NewsPanel({ kind, title, items }: { kind: string; title: string; items: BriefingItem[] }) {
  const state = useStore((s) => s.briefing);
  const openNews = useStore((s) => s.openNews);
  const read = state?.read ?? [];
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [state?.date]);
  const doneCount = items.filter((it) => read.includes(itemKey(kind, it.title))).length;
  const picks = items.filter((it) => it.highlight);
  const FOLD = 8;
  const primary = picks.length ? picks : items.slice(0, FOLD);
  const secondary = picks.length ? items.filter((it) => !it.highlight) : items.slice(FOLD);
  const news = state?.news;
  const collected = news ? (kind === 'tech' ? news.tech : news.world) : 0;

  return (
    <Panel
      title={title}
      action={
        <span className="flex items-center gap-3 text-[11px] text-muted-foreground">
          <span>{doneCount} of {items.length} read</span>
          {news && (
            <button onClick={() => openNews(news.date)} className="inline-flex items-center gap-1 hover:text-foreground" title="Every item the collector found today">
              <Newspaper size={12} /> {collected > items.length ? `All ${collected} in News` : 'Open in News'}
            </button>
          )}
        </span>
      }
    >
      <ul className="divide-y divide-border">
        {primary.map((it, i) => <NewsItemRow key={i} kind={kind} item={it} />)}
        {expanded && secondary.map((it, i) => <NewsItemRow key={`more-${i}`} kind={kind} item={it} compact />)}
      </ul>
      {secondary.length > 0 && (
        <button
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex w-full items-center justify-center gap-1 border-t border-border px-4 py-2.5 text-xs text-muted-foreground hover:text-foreground"
        >
          {expanded ? <><CaretUp size={12} /> Show fewer</> : <><CaretDown size={12} /> {secondary.length} more{picks.length ? ' from the collector' : ''}</>}
        </button>
      )}
    </Panel>
  );
}

function NewsItemRow({ kind, item: it, compact }: { kind: string; item: BriefingItem; compact?: boolean }) {
  const state = useStore((s) => s.briefing);
  const markRead = useStore((s) => s.markBriefingRead);
  const discussItem = useStore((s) => s.discussBriefingItem);
  const react = useStore((s) => s.reactToItem);
  const saveItem = useStore((s) => s.saveNewsItem);
  const unsaveItem = useStore((s) => s.unsaveNewsItem);
  const setActiveChat = useStore((s) => s.setActiveChat);
  const setView = useStore((s) => s.setView);
  const setBriefingOpen = useStore((s) => s.setBriefingOpen);
  const Icon = briefIcon(it.icon);
  const key = itemKey(kind, it.title);
  const isRead = state?.read.includes(key) ?? false;
  const link = state?.links?.[key];
  const mine = state?.reactions?.[key];
  const savedId = state?.saved?.[itemSlug(it.title)];
  const meta = [it.source, it.topic].filter(Boolean).join(' · ');
  return (
    <li className={cn('flex gap-3.5 transition-opacity', compact ? 'px-4 py-2.5 sm:px-5' : 'px-4 py-4 sm:px-5', isRead && 'opacity-60')}>
      <span className={cn('brief-accent mt-0.5 hidden shrink-0 place-items-center sm:grid', compact ? 'size-7' : 'size-8')} aria-hidden>
        <Icon size={compact ? 16 : 20} weight="duotone" />
      </span>
      <div className="min-w-0 flex-1">
        {it.url ? (
          <a href={it.url} target="_blank" rel="noreferrer" className={cn('inline-flex items-start gap-1 hover:underline', compact ? 'text-sm' : 'text-[15px]', isRead ? 'font-normal' : 'font-medium')}>
            {it.title}
            <ArrowSquareOut size={12} className="mt-1 shrink-0 text-muted-foreground" />
          </a>
        ) : (
          <span className={cn(compact && 'text-sm', isRead ? 'font-normal' : 'font-medium')}>{it.title}</span>
        )}
        {it.followUp && <span className="brief-accent ml-2 text-[11px]">follow-up</span>}
        {it.highlight && !compact && <span className="brief-accent ml-2 text-[11px]">pick</span>}
        {meta && <span className="ml-2 text-[11px] text-muted-foreground">{meta}</span>}
        {compact ? (
          it.why && <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{it.why}</p>
        ) : (
          /* Side by side when there is room: the "why" is the reason to
             read, the summary is the story. Stacked on a narrow screen. */
          <div className="mt-1 grid gap-x-8 gap-y-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
            {it.why && <p className="text-[15px] leading-relaxed text-foreground/90">{it.why}</p>}
            <p className="text-[13px] leading-relaxed text-muted-foreground">{it.summary}</p>
          </div>
        )}
        {/* the row of things you can DO with an item — in words, always visible */}
        <div className="mt-1.5 -ml-2 flex flex-wrap items-center gap-0.5">
          <Button
            variant="ghost" size="sm"
            className={cn('h-7 px-2 text-xs touch:h-10', isRead ? 'brief-accent' : 'text-muted-foreground')}
            aria-pressed={isRead} title={isRead ? 'Mark as unread' : undefined}
            onClick={() => void markRead(key, !isRead)}
          >
            {isRead ? <><CheckCircle size={13} weight="fill" /> Read</> : <><Circle size={13} /> Mark as read</>}
          </Button>
          <Button
            variant="ghost" size="sm"
            className={cn('h-7 px-2 text-xs touch:h-10', savedId ? 'brief-accent' : 'text-muted-foreground')}
            aria-pressed={!!savedId} title={savedId ? 'Remove from Saved' : undefined}
            onClick={() =>
              savedId
                ? void unsaveItem(savedId)
                : void saveItem({ date: state?.date ?? todayISO(), title: it.title, url: it.url, source: it.source, half: kind === 'world' ? 'world' : 'tech', why: it.why, summary: it.summary, icon: it.icon })
            }
          >
            <Star size={13} weight={savedId ? 'fill' : 'regular'} /> {savedId ? 'Saved' : 'Save'}
          </Button>
          <Button
            variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground touch:h-10"
            onClick={() => {
              if (link) {
                setActiveChat(link);
              } else {
                discussItem(key, `From today's briefing:\n\n**${it.title}**\n${it.why}${it.url ? `\n${it.url}` : ''}\n\nHelp me think through what this means for what I am working on.`);
              }
              setView('chat');
              setBriefingOpen(false);
            }}
          >
            <ChatCircleDots size={13} /> {link ? 'Open chat' : 'Discuss'}
          </Button>
          <span className="mx-1 h-3 w-px bg-border" aria-hidden />
          <Button
            variant="ghost" size="sm"
            className={cn('h-7 px-1.5 touch:h-10', mine === 1 ? 'brief-accent' : 'text-muted-foreground')}
            aria-pressed={mine === 1} aria-label="More like this" title="More like this — tomorrow's briefing learns from it"
            onClick={() => void react(key, it.title, mine === 1 ? 0 : 1)}
          >
            <ThumbsUp size={13} weight={mine === 1 ? 'fill' : 'regular'} />
          </Button>
          <Button
            variant="ghost" size="sm"
            className={cn('h-7 px-1.5 touch:h-10', mine === -1 ? 'brief-accent' : 'text-muted-foreground')}
            aria-pressed={mine === -1} aria-label="Less like this" title="Less like this — tomorrow's briefing learns from it"
            onClick={() => void react(key, it.title, mine === -1 ? 0 : -1)}
          >
            <ThumbsDown size={13} weight={mine === -1 ? 'fill' : 'regular'} />
          </Button>
        </div>
      </div>
    </li>
  );
}

/** Yesterday, from the records: the model's sentence over the real numbers. */
export function YesterdayPanel() {
  const state = useStore((s) => s.briefing);
  const b = state?.briefing;
  const y = state?.yesterday;
  if (!b?.yesterday?.note && !y?.done.length && !y?.quest) return null;
  const bits = y
    ? [
        `${y.done.length} todo${y.done.length === 1 ? '' : 's'} done`,
        y.quest ? (y.quest.done_at ? 'quest finished' : y.quest.accepted_at ? 'quest left open' : 'quest not taken') : null,
        `${y.reads} read`,
        y.learned ? 'lesson taken in' : null,
        y.reflection?.answer ? 'reflected' : null,
      ].filter(Boolean)
    : [];
  return (
    <Panel title="Yesterday" action={y && <span className="mono text-[11px] text-muted-foreground">{y.date}</span>}>
      <div className="px-4 py-3 sm:px-5">
        {b?.yesterday?.note && <p className="max-w-prose text-[15px] text-foreground/90">{b.yesterday.note}</p>}
        {bits.length > 0 && <p className="mt-1.5 text-xs text-muted-foreground">{bits.join(' · ')}</p>}
      </div>
    </Panel>
  );
}

/** One thing to take in. "Got it" is a read under a learn: key, so it counts toward Scholar. */
export function LearnPanel() {
  const state = useStore((s) => s.briefing);
  const markRead = useStore((s) => s.markBriefingRead);
  const discussItem = useStore((s) => s.discussBriefingItem);
  const setActiveChat = useStore((s) => s.setActiveChat);
  const setView = useStore((s) => s.setView);
  const setBriefingOpen = useStore((s) => s.setBriefingOpen);
  const b = state?.briefing;
  if (!b?.learn) return null;
  const key = itemKey('learn', b.learn.title);
  const got = state?.read.includes(key) ?? false;
  const link = state?.links?.[key];
  const Icon = briefIcon(b.learn.icon, Brain);
  return (
    <Panel title="Learn" action={b.learn.topic ? <span className="text-[11px] text-muted-foreground">{b.learn.topic}</span> : undefined}>
      <div className="flex gap-3.5 px-4 py-4 sm:px-5">
        <span className="brief-accent mt-0.5 shrink-0"><Icon size={26} weight="duotone" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="serif text-lg font-semibold text-balance">{b.learn.title}</h3>
          <p className="mt-1.5 max-w-[85ch] text-[15px] leading-relaxed text-foreground/90">{b.learn.body}</p>
          <div className="mt-3 flex flex-wrap items-center gap-1">
            <Button size="sm" variant={got ? 'secondary' : 'default'} aria-pressed={got} onClick={() => void markRead(key, !got)}>
              {got ? <><CheckCircle size={14} weight="fill" /> Got it</> : 'Got it'}
            </Button>
            {b.learn.url && (
              <Button asChild variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground">
                <a href={b.learn.url} target="_blank" rel="noreferrer"><ArrowSquareOut size={13} /> Go deeper</a>
              </Button>
            )}
            <Button
              variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground"
              onClick={() => {
                if (link) {
                  setActiveChat(link);
                } else {
                  discussItem(key, `From today's briefing, the lesson was:\n\n**${b.learn!.title}**\n${b.learn!.body}\n\nQuiz me on it with three short questions, then show me one way to apply it to what I am building.`);
                }
                setView('chat');
                setBriefingOpen(false);
              }}
            >
              <ChatCircleDots size={13} /> {link ? 'Open chat' : 'Quiz me'}
            </Button>
          </div>
        </div>
      </div>
    </Panel>
  );
}

/** The question of the day and the box to answer it in. Tomorrow's briefing reads the answer. */
export function ReflectPanel() {
  const state = useStore((s) => s.briefing);
  const save = useStore((s) => s.saveReflection);
  const b = state?.briefing;
  const saved = state?.reflection?.answer ?? '';
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved, state?.date]);
  if (!b?.reflect) return null;
  const dirty = text.trim() !== saved.trim();
  return (
    <Panel
      title="Reflect"
      action={
        saved ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <CheckCircle size={12} weight="fill" className="text-primary" /> answered
          </span>
        ) : undefined
      }
    >
      <div className="px-4 py-4 sm:px-5">
        {b.reflect.reply && <p className="brief-accent serif mb-3 max-w-prose text-[15px] italic">{b.reflect.reply}</p>}
        <p className="serif text-lg text-balance">{b.reflect.prompt}</p>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="A few lines is plenty."
          rows={4}
          className="mt-3"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && dirty) void save(text);
          }}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">Read by tomorrow's briefing, and by nothing else.</span>
          <Button size="sm" disabled={!dirty} onClick={() => void save(text)}>{saved ? 'Update' : 'Save'}</Button>
        </div>
      </div>
    </Panel>
  );
}

/** Level, points and badges — all derived from what you actually did. */
export function ProgressPanel({ compact }: { compact?: boolean }) {
  const state = useStore((s) => s.briefing);
  const p = state?.progress;
  if (!p) return null;
  const span = p.nextAt - p.levelFloor;
  const pct = span > 0 ? Math.round(((p.xp - p.levelFloor) / span) * 100) : 0;
  const earned = p.badges.filter((b) => b.earned_at);
  if (compact) {
    return (
      <span className="inline-flex items-center gap-2.5 text-xs text-muted-foreground" title={`${p.xp} xp · ${p.nextAt - p.xp} to the next level`}>
        <span className="brief-accent font-semibold">Level {p.level}</span>
        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-border">
          <span className="brief-dot block h-full rounded-full transition-[width] duration-700" style={{ width: `${pct}%` }} />
        </span>
        {p.todayXp > 0 && <span className="brief-accent tabular-nums">+{p.todayXp} today</span>}
        {earned.length > 0 && (
          <span className="inline-flex items-center gap-0.5">
            {earned.slice(-4).map((b) => {
              const I = briefIcon(b.icon, Trophy);
              return <I key={b.id} size={14} weight="fill" className="brief-accent" aria-label={b.name} />;
            })}
          </span>
        )}
      </span>
    );
  }
  return (
    <Panel title="Progress" action={<span className="mono text-[11px] text-muted-foreground tabular-nums">{p.xp} xp</span>}>
      <div className="px-4 py-4 sm:px-5">
        <div className="flex items-center gap-3">
          <span className="serif text-2xl font-semibold">Level {p.level}</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-border">
            <div className="brief-dot h-full rounded-full transition-[width] duration-700" style={{ width: `${pct}%` }} />
          </div>
          <span className="mono text-xs text-muted-foreground tabular-nums">{p.nextAt - p.xp} to next</span>
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">
          A quest is 50, a kept habit 10, a step 10, a reflection 15, a lesson 8, an item read 3.
          {p.todayXp > 0 ? ` +${p.todayXp} so far today.` : ''}
        </p>
        <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {p.badges.map((b) => {
            const I = briefIcon(b.icon, Trophy);
            const on = !!b.earned_at;
            return (
              <li key={b.id} className={cn('flex items-center gap-2.5 rounded-lg border px-3 py-2', on ? 'brief-border brief-bg' : 'border-border opacity-70')} title={b.hint}>
                <span className={cn('grid size-8 shrink-0 place-items-center rounded-md', on ? 'brief-accent' : 'text-muted-foreground')}>
                  <I size={18} weight={on ? 'fill' : 'regular'} />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{b.name}</div>
                  <div className="truncate text-[11px] text-muted-foreground">{on ? b.hint : `${b.have}/${b.need} · ${b.hint}`}</div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </Panel>
  );
}

function TodoPanel({
  todos, open, done, onAdd,
}: {
  todos: Todo[];
  open: Todo[];
  done: Todo[];
  onAdd: (text: string, due?: string | null, priority?: number, repeat?: Repeat) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [due, setDue] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [high, setHigh] = useState(false);
  const [repeat, setRepeat] = useState<Repeat>('none');

  function submit(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    void onAdd(t, due, high ? 2 : 1, repeat);
    setText(''); setDue(null); setPicking(false); setHigh(false); setRepeat('none');
  }

  return (
    <Panel title="Todos" action={<span className="text-[11px] text-muted-foreground">{open.length} open</span>}>
      <form onSubmit={submit} className="space-y-2 border-b border-border px-4 py-3">
        <div className="flex gap-2">
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a todo…" aria-label="New todo" className="flex-1" />
          <Button type="submit" size="sm" disabled={!text.trim()} className="touch:h-10"><Plus size={14} /> Add</Button>
        </div>
        {text.trim() && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip on={due === todayISO()} onClick={() => { setDue(due === todayISO() ? null : todayISO()); setPicking(false); }}>Today</Chip>
            <Chip on={due === todayISO(1)} onClick={() => { setDue(due === todayISO(1) ? null : todayISO(1)); setPicking(false); }}>Tomorrow</Chip>
            {picking ? (
              <Input type="date" autoFocus value={due ?? ''} onChange={(e) => setDue(e.target.value || null)} className="h-8 w-[150px] touch:h-10" aria-label="Due date" />
            ) : (
              <Chip on={!!due && due !== todayISO() && due !== todayISO(1)} onClick={() => setPicking(true)}>
                {due && due !== todayISO() && due !== todayISO(1) ? due : 'Pick date'}
              </Chip>
            )}
            <Chip on={high} onClick={() => setHigh(!high)}>High</Chip>
            <Select value={repeat} onValueChange={(v) => setRepeat(v as Repeat)}>
              <SelectTrigger aria-label="Repeat" className={cn('h-8 w-auto gap-1 rounded-full px-3 text-xs touch:h-10', repeat !== 'none' && 'border-accent-foreground/60 bg-accent text-accent-foreground')}>
                <RepeatIcon size={12} />
                <SelectValue>{repeat === 'none' ? 'Repeat' : REPEAT_LABEL[repeat]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(REPEAT_LABEL) as Repeat[]).map((r) => <SelectItem key={r} value={r}>{REPEAT_LABEL[r]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
      </form>
      {open.length === 0 && done.length === 0 ? (
        <EmptyState compact title="Nothing here yet">Add the three things tomorrow&rsquo;s briefing should remind you about.</EmptyState>
      ) : (
        <ul className="divide-y divide-border">
          {open.map((t) => <TodoRow key={t.id} todo={t} steps={todos.filter((s) => s.step_of === t.id)} />)}
          {done.length > 0 && <li className="px-4 py-2 text-[11px] tracking-wide text-muted-foreground uppercase">done · {done.length}</li>}
          {done.slice(0, 8).map((t) => <TodoRow key={t.id} todo={t} />)}
        </ul>
      )}
    </Panel>
  );
}

/** One todo. The whole left side toggles; steps nest beneath it. */
export function TodoRow({ todo, steps, compact }: { todo: Todo; steps?: Todo[]; compact?: boolean }) {
  const setTodoDone = useStore((s) => s.setTodoDone);
  const removeTodo = useStore((s) => s.removeTodo);
  const breakdown = useStore((s) => s.breakdownTodo);
  const [busy, setBusy] = useState(false);
  const due = dueLabel(todo.due);
  const isDone = !!todo.done;
  const isStep = !!todo.step_of;
  const stepsDone = steps?.filter((s) => s.done).length ?? 0;

  return (
    <>
      <li className={cn('group flex items-start gap-2', compact ? 'py-1' : 'px-4 py-2.5 touch:min-h-11', isStep && 'pl-9')}>
        <button
          onClick={() => void setTodoDone(todo.id, !isDone)}
          aria-pressed={isDone}
          aria-label={isDone ? `Mark "${todo.text}" not done` : `Mark "${todo.text}" done`}
          className="tap-row -my-1 flex min-w-0 flex-1 items-start gap-2.5 rounded-md py-1 text-left"
        >
          <span className={cn('mt-0.5 shrink-0 text-primary', isStep && 'opacity-80')}>
            {isDone ? <CheckCircle size={isStep ? 15 : 18} weight="fill" /> : <Circle size={isStep ? 15 : 18} />}
          </span>
          <span className="min-w-0 flex-1">
            <span className={cn(isStep ? 'text-[13px]' : 'text-sm', 'block', isDone && 'text-muted-foreground line-through')}>{todo.text}</span>
            {!isDone && (todo.priority === 2 || due || todo.repeat !== 'none' || todo.source === 'briefing' || (steps?.length ?? 0) > 0) && (
              <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                {todo.priority === 2 && <span className="text-highlight">high</span>}
                {due && <span className={cn('mono', due.overdue ? 'text-destructive' : 'text-muted-foreground')}>{due.text}</span>}
                {todo.repeat !== 'none' && (
                  <span className="inline-flex items-center gap-0.5 text-muted-foreground"><RepeatIcon size={11} /> {todo.repeat}</span>
                )}
                {(steps?.length ?? 0) > 0 && (
                  <span className="mono text-muted-foreground tabular-nums">{stepsDone}/{steps!.length} steps</span>
                )}
                {todo.source === 'briefing' && <span className="text-muted-foreground">from the briefing</span>}
              </span>
            )}
          </span>
        </button>
        {!compact && !isStep && (
          <>
            {/* the AI endpoint, earning its keep outside the briefing */}
            {!isDone && !steps?.length && (
              <button
                onClick={async () => {
                  setBusy(true);
                  await breakdown(todo.id);
                  setBusy(false);
                }}
                disabled={busy}
                className={cn(ROW_ACTION, 'hover:text-foreground')}
                aria-label={`Break "${todo.text}" into steps`}
                title="Break into steps"
              >
                {busy ? <ArrowsClockwise size={14} className="animate-spin" /> : <TreeStructure size={14} />}
              </button>
            )}
            <button onClick={() => void removeTodo(todo.id)} className={cn(ROW_ACTION, 'hover:text-destructive')} aria-label={`Delete ${todo.text}`}>
              <Trash size={14} />
            </button>
          </>
        )}
      </li>
      {steps?.map((s) => <TodoRow key={s.id} todo={s} />)}
    </>
  );
}

function CalendarPanel({
  upcoming, calEvents, today, mode, setMode, picked, onPick, feeds, syncing, onRefresh, onAdd, onRemove,
}: {
  upcoming: [string, CalEvent[]][];
  calEvents: CalEvent[];
  today: string;
  mode: 'list' | 'month';
  setMode: (m: 'list' | 'month') => void;
  picked: string;
  onPick: (d: string) => void;
  feeds: { label: string; error: string | null; at: number | null }[];
  syncing: boolean;
  onRefresh: () => Promise<void>;
  onAdd: (e: { title: string; start: string; allDay?: boolean }) => Promise<void>;
  onRemove: (id: number) => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(today);
  const [time, setTime] = useState('');

  function submit(e: FormEvent) {
    e.preventDefault();
    const t = title.trim();
    if (!t || !date) return;
    void onAdd({ title: t, start: time ? `${date}T${time}` : date, allDay: !time });
    setTitle(''); setTime('');
  }

  return (
    <Panel
      title="Calendar"
      action={
        <div className="flex items-center gap-1">
          {feeds.length > 0 && (
            <button onClick={() => void onRefresh()} disabled={syncing} aria-label="Refresh subscribed calendars"
              className="grid size-7 place-items-center rounded text-muted-foreground hover:text-foreground touch:size-9">
              <ArrowsClockwise size={14} className={cn(syncing && 'animate-spin')} />
            </button>
          )}
          <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5">
            <button onClick={() => setMode('list')} aria-pressed={mode === 'list'} aria-label="List view"
              className={cn('grid size-7 place-items-center rounded touch:size-9', mode === 'list' ? 'bg-accent text-accent-foreground' : 'text-muted-foreground')}>
              <ListBullets size={14} />
            </button>
            <button onClick={() => setMode('month')} aria-pressed={mode === 'month'} aria-label="Month view"
              className={cn('grid size-7 place-items-center rounded touch:size-9', mode === 'month' ? 'bg-accent text-accent-foreground' : 'text-muted-foreground')}>
              <SquaresFour size={14} />
            </button>
          </div>
        </div>
      }
    >
      <form onSubmit={submit} className="space-y-2 border-b border-border px-4 py-3">
        <div className="flex gap-2">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add an event…" aria-label="Event title" className="flex-1" />
          <Button type="submit" size="sm" disabled={!title.trim()} className="touch:h-10"><Plus size={14} /> Add</Button>
        </div>
        {title.trim() && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip on={date === today} onClick={() => setDate(today)}>Today</Chip>
            <Chip on={date === todayISO(1)} onClick={() => setDate(todayISO(1))}>Tomorrow</Chip>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 w-[150px] touch:h-10" aria-label="Event date" />
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="h-8 w-[110px] touch:h-10" aria-label="Time — blank means all day" />
            {!time && <span className="text-xs text-muted-foreground">all day</span>}
          </div>
        )}
      </form>

      {feeds.length > 0 && (
        <p className="border-b border-border px-4 py-1.5 text-[11px] text-muted-foreground">
          {feeds.some((f) => f.error)
            ? `Subscription problem — ${feeds.find((f) => f.error)?.error}`
            : `Syncing ${feeds.map((f) => f.label).join(', ')} automatically`}
        </p>
      )}

      {mode === 'month' ? (
        <MonthGrid events={calEvents} today={today} picked={picked} onPick={onPick} />
      ) : upcoming.length === 0 ? (
        <EmptyState compact title="Nothing scheduled">Events you add here show up in the morning briefing.</EmptyState>
      ) : (
        <div>
          {upcoming.map(([day, list]) => (
            <div key={day}>
              <div className="border-b border-border/60 px-4 py-1.5 text-[11px] tracking-wide text-muted-foreground uppercase">{dayHeading(day)}</div>
              <ul className="divide-y divide-border">
                {list.map((e) => (
                  <li key={e.id} className="group flex items-start gap-3 px-4 py-3 touch:min-h-11">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-sm font-medium">
                        <span className="min-w-0 truncate">{e.title}</span>
                        {subscribed(e) && <CloudCheck size={13} className="shrink-0 text-muted-foreground" aria-label="From a subscribed calendar" />}
                      </div>
                      <div className="mono text-xs text-muted-foreground">{timeRange(e)}</div>
                    </div>
                    {!subscribed(e) && (
                      <button onClick={() => void onRemove(e.id)} className={cn(ROW_ACTION, 'hover:text-destructive')} aria-label={`Delete ${e.title}`}>
                        <Trash size={14} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

/** A month grid. Days carry their events; picking one lists them below. */
function MonthGrid({ events, today, onPick, picked }: { events: CalEvent[]; today: string; onPick: (d: string) => void; picked: string }) {
  const [monthOf, setMonthOf] = useState(() => picked.slice(0, 7));
  const [year, month] = monthOf.split('-').map(Number);

  const byDay = useMemo(() => {
    const m = new Map<string, CalEvent[]>();
    for (const e of events) {
      const key = e.start.slice(0, 10);
      m.set(key, [...(m.get(key) ?? []), e]);
    }
    return m;
  }, [events]);

  const first = new Date(year, month - 1, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const cells: (string | null)[] = [
    ...Array<null>(startOffset).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${monthOf}-${String(i + 1).padStart(2, '0')}`),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  function shift(by: number) {
    const d = new Date(year, month - 1 + by, 1);
    setMonthOf(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  const pickedEvents = byDay.get(picked) ?? [];
  return (
    <div>
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <Button variant="ghost" size="icon-sm" onClick={() => shift(-1)} aria-label="Previous month"><CaretLeft size={14} /></Button>
        <span className="text-sm font-medium">{first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
        <Button variant="ghost" size="icon-sm" onClick={() => shift(1)} aria-label="Next month"><CaretRight size={14} /></Button>
      </div>
      <div className="grid grid-cols-7 gap-px border-y border-border bg-border">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <div key={i} className="bg-card py-1 text-center text-[10px] tracking-wide text-muted-foreground uppercase">{d}</div>
        ))}
        {cells.map((day, i) =>
          day === null ? (
            <div key={i} className="min-h-12 bg-card/40" />
          ) : (
            <button key={i} onClick={() => onPick(day)} aria-pressed={day === picked}
              aria-label={`${day}, ${(byDay.get(day) ?? []).length} events`}
              className={cn('min-h-12 bg-card p-1 text-left transition-colors touch:min-h-14', day === picked ? 'bg-accent' : 'hover:bg-secondary/60')}>
              <span className={cn('mono text-[11px]', day === today ? 'font-bold text-primary' : day === picked ? 'text-accent-foreground' : 'text-muted-foreground')}>
                {Number(day.slice(-2))}
              </span>
              <span className="mt-0.5 flex flex-wrap gap-0.5">
                {(byDay.get(day) ?? []).slice(0, 4).map((e) => <span key={e.id} className="brief-dot size-1.5 rounded-full" />)}
              </span>
            </button>
          ),
        )}
      </div>
      <div className="px-4 py-3">
        <div className="mb-1 text-[11px] tracking-wide text-muted-foreground uppercase">{dayHeading(picked)}</div>
        {pickedEvents.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing on this day.</p>
        ) : (
          <ul className="space-y-1.5">
            {pickedEvents.map((e) => (
              <li key={e.id} className="flex items-baseline gap-2 text-sm">
                <span className="mono shrink-0 text-xs text-muted-foreground">{timeRange(e)}</span>
                <span className="min-w-0 flex-1">{e.title}</span>
                {subscribed(e) && <CloudCheck size={13} className="shrink-0 text-muted-foreground" aria-label="From a subscribed calendar" />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
