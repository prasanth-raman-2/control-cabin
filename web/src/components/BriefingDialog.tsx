import { useMemo } from 'react';
import { ArrowClockwise, CheckCircle, Flame, GearSix, Trophy } from '@phosphor-icons/react';
import { useStore } from '../store';
import { BriefingNotice, FocusPanel, LearnPanel, NewsPanel, ProgressPanel, QuestPanel, ReflectPanel, Ring, Stat, YesterdayPanel, todayISO } from './TodayView';
import BriefArt, { briefStyle } from './BriefArt';
import { useAppearance } from '@/lib/appearance';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { SectionName } from '../types';

/**
 * The morning briefing.
 *
 * Wide on purpose: at 760px the quest could only be a sentence and the news was
 * a stacked list. With real width the quest carries its steps and the two news
 * halves sit side by side, so a morning reads in one glance instead of a scroll.
 *
 * Opens itself once a day on a fresh landing — never over a chat you are in the
 * middle of — and is reachable any time from Today. The panels are the same
 * components the Today page uses, so the two can never drift apart.
 */
export default function BriefingDialog() {
  const state = useStore((s) => s.briefing);
  const prefs = useStore((s) => s.briefingPrefs);
  const open = useStore((s) => s.briefingOpen);
  const autoOpened = useStore((s) => s.briefingAutoOpened);
  const setOpen = useStore((s) => s.setBriefingOpen);
  const setView = useStore((s) => s.setView);
  const regenerate = useStore((s) => s.regenerateBriefing);
  const todos = useStore((s) => s.todos);
  const { resolved } = useAppearance();

  const b = state?.briefing;
  const busy = state?.status === 'generating' || state?.status === 'regenerating';
  const sections: SectionName[] = prefs?.sections ?? ['quest', 'yesterday', 'focus', 'learn', 'tech', 'world', 'reflect', 'progress'];

  const stats = useMemo(() => {
    const today = todayISO();
    const dueToday = todos.filter((t) => !t.step_of && t.due && t.due <= today);
    const doneToday = todos.filter((t) => t.done && t.done_at && new Date(t.done_at).toISOString().slice(0, 10) === today);
    return {
      done: doneToday.length,
      habits: todos.filter((t) => t.repeat !== 'none' && !t.done).length,
      open: todos.filter((t) => !t.done && !t.step_of).length,
      pct: dueToday.length ? Math.round((dueToday.filter((t) => t.done).length / dueToday.length) * 100) : doneToday.length ? 100 : 0,
    };
  }, [todos]);

  const dateLabel = state?.date
    ? new Date(state.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
    : '';
  const writtenAt = state?.generatedAt
    ? new Date(state.generatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* The width override has to use the `sm:` key: DialogContent ships
          `sm:max-w-lg`, and tailwind-merge treats a plain `max-w-none` as a
          different key, so both survived and the responsive one won — which is
          why the modal stayed at 32rem however wide the value was. */}
      <DialogContent
        data-brief={b?.theme ?? 'forest'}
        style={briefStyle(b, prefs, resolved === 'light')}
        className="flex h-[94dvh] max-h-[94dvh] w-[min(1400px,95vw)] max-w-[95vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1400px,95vw)]"
      >
        {/* ---------- the day, at the top ---------- */}
        <div className="brief-bg relative shrink-0 overflow-hidden px-6 pt-7 pb-6 sm:px-10">
          <div className="brief-dot brief-sheen pointer-events-none absolute -top-24 -right-16 size-72 rounded-full opacity-20 blur-3xl" aria-hidden />
          {b?.art && (
            <BriefArt
              art={b.art}
              className="pointer-events-none absolute inset-y-0 right-0 h-full w-[min(50%,700px)] opacity-90 [mask-image:linear-gradient(to_right,transparent,black_40%)]"
            />
          )}
          <DialogHeader className="relative text-left">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[11px] tracking-wide text-muted-foreground uppercase">
                  {dateLabel}
                  {b?.mood && <span className="brief-accent ml-2 normal-case tracking-normal">· {b.mood}</span>}
                </div>
                <DialogTitle className="serif mt-0.5 text-3xl font-semibold text-balance sm:text-4xl">
                  {b?.title ?? 'Your briefing'}
                </DialogTitle>
                {b?.headline && <p className="brief-accent serif mt-1 text-lg text-balance italic sm:text-xl">{b.headline}</p>}
                <DialogDescription className="mt-2 max-w-prose text-[15px] text-foreground/90">{b?.greeting ?? ''}</DialogDescription>
              </div>
              <Ring pct={stats.pct} />
            </div>
          </DialogHeader>

          <div className="relative mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <Stat icon={<CheckCircle size={13} weight="fill" />} label="done today" value={stats.done} />
            <Stat icon={<Flame size={13} weight="fill" />} label="habits live" value={stats.habits} />
            <Stat icon={<Trophy size={13} weight="fill" />} label="still open" value={stats.open} />
            {(state?.streak ?? 0) > 0 && <span className="brief-accent font-medium">{state?.streak}-day quest streak</span>}
            <ProgressPanel compact />
          </div>
        </div>

        {/* ---------- the briefing itself ---------- */}
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-6 sm:px-10">
          <BriefingNotice state={state} />

          {/* One column, full width. Side-by-side halves squeezed each headline
              into three ragged lines; the width is better spent on line length. */}
          {sections.map((name) => {
            if (name === 'quest') return <QuestPanel key={name} />;
            if (name === 'yesterday') return <YesterdayPanel key={name} />;
            if (name === 'focus') return <FocusPanel key={name} />;
            if (name === 'learn') return <LearnPanel key={name} />;
            if (name === 'reflect') return <ReflectPanel key={name} />;
            if (name === 'progress') return <ProgressPanel key={name} />;
            const items = name === 'tech' ? b?.tech : b?.world;
            if (!items?.length) return null;
            return <NewsPanel key={name} kind={name} title={name === 'tech' ? 'In tech' : 'In the world'} items={items} />;
          })}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-6 py-3 sm:px-10">
          <span className="text-xs text-muted-foreground">
            {writtenAt ? `Written at ${writtenAt}` : ''}
            {(state?.done30 ?? 0) > 0 && <span className="ml-2">· {state?.done30} quests in 30 days</span>}
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                setOpen(false);
                setView('briefing');
              }}
              aria-label="Briefing settings"
              title="Briefing settings"
            >
              <GearSix size={14} />
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={() => void regenerate()} disabled={busy} aria-label="Regenerate the briefing" title="Regenerate — searches the web again">
              <ArrowClockwise size={14} className={busy ? 'animate-spin' : undefined} />
            </Button>
            <Button size="sm" onClick={() => setOpen(false)}>
              {autoOpened ? 'Start the day' : 'Close'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
