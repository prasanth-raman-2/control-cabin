import { Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Bell, Briefcase, CalendarCheck, ChatCircle, Circle, CircleNotch, Code, GearSix, GitDiff, Globe, List, Moon, Newspaper, SlidersHorizontal, Sun, TerminalWindow } from '@phosphor-icons/react';
import { useStore } from './store';
import { askNotificationPermission, notificationPermission } from './lib/notify';
import FileFinderDialog from './components/FileFinderDialog';
import Toasts from './components/Toasts';
import CodeTheme from './components/CodeTheme';
import type { View } from './store';
import Login from './components/Login';
import Sidebar from './components/Sidebar';
import ChatView from './components/ChatView';
import Robo from './components/Robo';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { setAppearance, useAppearance } from '@/lib/appearance';
import { BREAKPOINTS, useMediaQuery } from '@/lib/useMediaQuery';
import { cn } from '@/lib/utils';

/**
 * Everything except the chat pane is code-split. The terminal drags in xterm, the
 * browser tab an iframe shell, config/settings their own editors — none of which a
 * phone on a hotel wifi should download to read one chat. Chat stays eager: it is
 * the landing view.
 */
const TerminalView = lazy(() => import('./components/TerminalView'));
const ConfigCenter = lazy(() => import('./components/ConfigCenter'));
const BrowserTab = lazy(() => import('./components/BrowserTab'));
const SettingsPage = lazy(() => import('./components/SettingsPage'));
const TodayView = lazy(() => import('./components/TodayView'));
const NewsView = lazy(() => import('./components/NewsView'));
const BriefingDialog = lazy(() => import('./components/BriefingDialog'));
const BriefingSettings = lazy(() => import('./components/BriefingSettings'));
const ReviewView = lazy(() => import('./components/ReviewView'));
const CodeView = lazy(() => import('./components/CodeView'));
const MemoryDialog = lazy(() => import('./components/MemoryDialog'));

const TABS: { id: View; label: string; icon: (active: boolean) => ReactNode }[] = [
  { id: 'chat', label: 'Chat', icon: (a) => <ChatCircle size={16} weight={a ? 'fill' : 'regular'} /> },
  { id: 'review', label: 'Review', icon: (a) => <GitDiff size={16} weight={a ? 'fill' : 'regular'} /> },
  { id: 'code', label: 'Code', icon: (a) => <Code size={16} weight={a ? 'bold' : 'regular'} /> },
  { id: 'today', label: 'Today', icon: (a) => <TodayTabIcon active={a} /> },
  { id: 'news', label: 'News', icon: (a) => <Newspaper size={16} weight={a ? 'fill' : 'regular'} /> },
  { id: 'terminal', label: 'Terminal', icon: (a) => <TerminalWindow size={16} weight={a ? 'fill' : 'regular'} /> },
  { id: 'config', label: 'Config', icon: (a) => <SlidersHorizontal size={16} weight={a ? 'fill' : 'regular'} /> },
  { id: 'browser', label: 'Browser', icon: (a) => <Globe size={16} weight={a ? 'fill' : 'regular'} /> },
];

/** The Today icon carries a dot while a fresh briefing is unread — the quiet
 *  alternative to a dialog that opens over whatever you were doing. */
function TodayTabIcon({ active }: { active: boolean }) {
  const unread = useStore((s) => s.briefingUnread);
  return (
    <span className="relative inline-flex">
      <CalendarCheck size={16} weight={active ? 'fill' : 'regular'} />
      {unread && (
        <>
          <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-highlight ring-2 ring-background" />
          {/* a bare span with aria-label is not exposed; this is what a screen reader hears */}
          <span role="status" className="sr-only">
            New briefing ready
          </span>
        </>
      )}
    </span>
  );
}

function NotifyButton() {
  const [perm, setPerm] = useState(notificationPermission);
  if (perm !== 'default') return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="touch:size-10"
          aria-label="Turn on notifications"
          onClick={() => void askNotificationPermission().then(setPerm)}
        >
          <Bell size={16} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Notify me when Claude finishes or needs an OK while I’m in another tab</TooltipContent>
    </Tooltip>
  );
}

/** The Memory dialog loads its code (and CodeMirror) only once someone opens it. */
function MemoryHost() {
  const open = useStore((s) => !!s.memoryDir);
  const [used, setUsed] = useState(false);
  useEffect(() => {
    if (open) setUsed(true);
  }, [open]);
  if (!used) return null;
  return (
    <Suspense fallback={null}>
      <MemoryDialog />
    </Suspense>
  );
}

/** Held space while a code-split view arrives — never a blank pane. */
function PaneLoading() {
  return (
    <div className="grid h-full place-items-center" aria-busy="true">
      <CircleNotch size={18} className="animate-spin text-muted-foreground" />
      <span className="sr-only">Loading view</span>
    </div>
  );
}

export default function App() {
  const { authed, init, view, setView, wsUp, setNavOpen, workMode, setWorkMode } = useStore();
  const isMdUp = useMediaQuery(BREAKPOINTS.md);
  const { resolved: theme } = useAppearance();
  /**
   * A lazy view stays mounted once opened: the terminal keeps its PTYs and the
   * browser its stream, exactly as they did when every view was mounted eagerly.
   * Settings is the deliberate exception — its cards probe systemd, so it unmounts.
   */
  const [visited, setVisited] = useState<View[]>(['chat']);
  // the Code tab only where this server can run VS Code
  const vscodeOn = useStore((s) => s.vscode.enabled && s.vscode.available);
  const seen = useMemo(() => new Set(visited), [visited]);

  useEffect(() => {
    void init();
  }, []);

  /**
   * A tab switch glides: the pane under the header fades out and the next one rises
   * in (index.css, "View transitions"). Plain switch where the API is missing or
   * motion is reduced. Focus stays on the tab that was clicked, which persists.
   */
  const goTo = (v: View) => {
    if (v === view) return;
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (typeof doc.startViewTransition !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setView(v);
      return;
    }
    doc.startViewTransition(() => flushSync(() => setView(v)));
  };

  useEffect(() => {
    setVisited((v) => (v.includes(view) ? v : [...v, view]));
  }, [view]);

  // X2: first paint is a brand moment, not the word "loading…"
  if (authed === null)
    return (
      <div className="grid h-app place-items-center" aria-busy="true">
        <div className="motion-slow animate-in fade-in-0 flex flex-col items-center gap-3">
          <Robo size={72} mood="thinking" />
          <div className="serif text-2xl font-semibold tracking-tight">Control Cabin</div>
          <CircleNotch size={16} className="animate-spin text-muted-foreground" />
          <span className="sr-only">Loading</span>
        </div>
      </div>
    );
  if (!authed) return <Login />;


  return (
    <div className="flex h-app">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="safe-x flex h-11 shrink-0 items-center gap-1 border-b border-border bg-card/50 px-2 sm:px-3">
          {/* §14b: below md the sidebar is a drawer with no rail left behind, so the
              only way back to the chat list is this button. */}
          {!isMdUp && (
            <Button variant="ghost" size="icon" onClick={() => setNavOpen(true)} aria-label="Open chats" className="shrink-0">
              <List size={18} />
            </Button>
          )}
          {/* H2: under sm: the labels would overflow — icons carry the view, tooltips carry the name */}
          <nav className="nav-pill flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" aria-label="Main views">{TABS.filter((t) => t.id !== 'code' || vscodeOn).map((t) => {
            const active = view === t.id;
            return (
              <Tooltip key={t.id}>
                <TooltipTrigger asChild>
                  <Button
                    onClick={() => goTo(t.id)}
                    variant="ghost"
                    size="sm"
                    aria-label={t.label}
                    aria-current={active ? 'page' : undefined}
                    // touch: a 32px control is a miss waiting to happen — 40px on coarse pointers
                    className={cn('shrink-0 touch:h-10 touch:px-3 px-2 sm:px-3', active && 'bg-accent font-medium text-accent-foreground')}
                  >
                    {t.icon(active)}
                    <span className="hidden sm:inline">{t.label}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.label}</TooltipContent>
              </Tooltip>
            );
          })}</nav>
          <div className="ml-auto flex shrink-0 items-center gap-1 text-xs sm:gap-2">
            {/* H1: the dot alone carries the state — the label bought nothing but width */}
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  role="status"
                  aria-live="polite"
                  aria-label={wsUp ? 'Connected' : 'Reconnecting'}
                  className="flex size-5 items-center justify-center"
                >
                  {/* D6: status dots are CSS-sized — the icon scale starts at 12, which is a pip, not a dot */}
                  <Circle weight="fill" className={cn('size-2', wsUp ? 'text-primary' : 'pulse-dot text-destructive')} />
                </span>
              </TooltipTrigger>
              <TooltipContent>{wsUp ? 'Connected' : 'Reconnecting — events will replay when back'}</TooltipContent>
            </Tooltip>
            {/* Offered until the browser has an answer: then the tab title count and desktop
                notifications say when an answer is done or Claude needs an OK */}
            <NotifyButton />
            {/* Work mode: chats in the private folders ([privacy] in config.ini) leave every list */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setWorkMode(!workMode)}
                  aria-pressed={workMode}
                  aria-label={workMode ? 'Work mode on — private chats hidden' : 'Work mode off — all chats shown'}
                  className={cn('touch:size-10', workMode && 'bg-accent text-accent-foreground')}
                >
                  <Briefcase size={16} weight={workMode ? 'fill' : 'regular'} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{workMode ? 'Work mode: private chats are hidden' : 'Personal: all chats are shown'}</TooltipContent>
            </Tooltip>
            {/* US-7: one click from anywhere, no trip to Settings. Sets an explicit
                mode, so this leaves System if that was on — the Settings card
                reflects that the next time it is opened. */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setAppearance({ mode: theme === 'dark' ? 'light' : 'dark' })}
                  aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                  className="touch:size-10"
                >
                  {/* both icons stay mounted and cross-fade opacity, rather than one
                      replacing the other, so there is something to animate at all;
                      the app-wide reduced-motion rule (index.css) flattens this
                      transition like every other */}
                  <span className="relative grid size-4 place-items-center">
                    <Sun size={16} className={cn('absolute transition-opacity duration-[var(--motion-fast)]', theme === 'dark' ? 'opacity-100' : 'opacity-0')} />
                    <Moon size={16} className={cn('absolute transition-opacity duration-[var(--motion-fast)]', theme === 'dark' ? 'opacity-0' : 'opacity-100')} />
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setView('settings')}
                  aria-label="Settings"
                  className={cn('touch:size-10', view === 'settings' && 'bg-accent text-accent-foreground')}
                >
                  <GearSix size={16} weight={view === 'settings' ? 'fill' : 'regular'} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Settings</TooltipContent>
            </Tooltip>
          </div>
        </header>
        <CodeTheme />
        <MemoryHost />
        <FileFinderDialog />
        <Toasts />
        {/* the briefing is a wide modal: it arrives once a day wherever you are */}
        <Suspense fallback={null}>
          <BriefingDialog />
        </Suspense>
        <main className="vt-main min-h-0 flex-1">
          <div className={view === 'chat' ? 'h-full' : 'hidden'}>
            <ChatView />
          </div>
          {seen.has('briefing') && (
            <div className={view === 'briefing' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PaneLoading />}>
                <BriefingSettings />
              </Suspense>
            </div>
          )}
          {seen.has('today') && (
            <div className={view === 'today' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PaneLoading />}>
                <TodayView />
              </Suspense>
            </div>
          )}
          {seen.has('news') && (
            <div className={view === 'news' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PaneLoading />}>
                <NewsView />
              </Suspense>
            </div>
          )}
          {seen.has('terminal') && (
            <div className={view === 'terminal' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PaneLoading />}>
                <TerminalView />
              </Suspense>
            </div>
          )}
          {seen.has('config') && (
            <div className={view === 'config' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PaneLoading />}>
                <ConfigCenter />
              </Suspense>
            </div>
          )}
          {seen.has('browser') && (
            <div className={view === 'browser' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PaneLoading />}>
                <BrowserTab />
              </Suspense>
            </div>
          )}
          {/* VS Code stays mounted once opened: reloading it on every tab switch would lose its state */}
          {seen.has('code') && (
            <div className={view === 'code' ? 'h-full' : 'hidden'}>
              <Suspense fallback={<PaneLoading />}>
                <CodeView />
              </Suspense>
            </div>
          )}
          {/* mounted on demand: git status across a folder of repos is not free */}
          {view === 'review' && (
            <div className="h-full">
              <Suspense fallback={<PaneLoading />}>
                <ReviewView />
              </Suspense>
            </div>
          )}
          {/* mounted on demand: its cards probe systemd, which is not free */}
          {view === 'settings' && (
            <div className="h-full">
              <Suspense fallback={<PaneLoading />}>
                <SettingsPage />
              </Suspense>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
