import { useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { ArrowsLeftRight, Minus, Plus, TerminalWindow, X } from '@phosphor-icons/react';
import { wsc } from '../ws';
import { useStore } from '../store';
import EmptyState from './EmptyState';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { subscribe, terminalTheme, useAppearance } from '@/lib/appearance';
import { BREAKPOINTS, useMediaQuery } from '@/lib/useMediaQuery';
import { cn } from '@/lib/utils';

/** base64 of a UTF-8 string — the pty channel's wire format. */
function b64(data: string): string {
  return btoa(unescape(encodeURIComponent(data)));
}

/**
 * §14d: a soft keyboard has no Esc, Tab, Ctrl or arrow keys, which makes a terminal
 * (and the claude TUI in particular) unusable by touch. These are the keys you
 * cannot do without, as one scrollable row above the grid.
 */
const TOUCH_KEYS: { label: string; data: string; title: string }[] = [
  { label: 'esc', data: '\x1b', title: 'Escape' },
  { label: 'tab', data: '\t', title: 'Tab' },
  { label: '^C', data: '\x03', title: 'Interrupt (Ctrl+C)' },
  { label: '^D', data: '\x04', title: 'EOF (Ctrl+D)' },
  { label: '^R', data: '\x12', title: 'Reverse search (Ctrl+R)' },
  { label: '^L', data: '\x0c', title: 'Clear (Ctrl+L)' },
  { label: '↑', data: '\x1b[A', title: 'Up' },
  { label: '↓', data: '\x1b[B', title: 'Down' },
  { label: '←', data: '\x1b[D', title: 'Left' },
  { label: '→', data: '\x1b[C', title: 'Right' },
  { label: '⇧tab', data: '\x1b[Z', title: 'Shift+Tab' },
];

let ptyCounter = 0;

/** T3: the terminal font size is a per-person setting, not a constant. */
const FONT_KEY = 'cc.term.fontSize';
const FONT_MIN = 11;
const FONT_MAX = 20;
const FONT_DEFAULT = 13;

function clampFont(n: number): number {
  return Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(n)));
}

function readFontSize(): number {
  try {
    const n = Number(localStorage.getItem(FONT_KEY));
    return Number.isFinite(n) && n > 0 ? clampFont(n) : FONT_DEFAULT;
  } catch {
    return FONT_DEFAULT;
  }
}

interface TermSession {
  ptyId: string;
  label: string;
}

function XTerm({
  ptyId,
  mode,
  cwd,
  resume,
  fontSize,
}: {
  ptyId: string;
  mode: string;
  cwd?: string;
  resume?: string;
  fontSize: number;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  /** T2: xterm keeps focus on its hidden textarea — that is the only honest signal. */
  const [focused, setFocused] = useState(false);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  /** read inside the mount effect, which must not re-run when the size changes */
  const fontRef = useRef(fontSize);
  fontRef.current = fontSize;

  useEffect(() => {
    const term = new Terminal({
      fontSize: fontRef.current,
      fontFamily: "'JetBrains Mono Variable', ui-monospace, SFMono-Regular, Menlo, monospace",
      theme: terminalTheme(),
      cursorBlink: true,
      scrollback: 10000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(boxRef.current!);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    wsc.send({ type: 'pty.open', ptyId, mode, cwd, resume, cols: term.cols, rows: term.rows });

    const offWs = wsc.on((m: any) => {
      if (m.ptyId !== ptyId) return;
      if (m.type === 'pty.data') term.write(Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)));
      if (m.type === 'pty.exit') term.write(`\r\n\x1b[33m[process exited: ${m.code}]\x1b[0m\r\n`);
    });
    const offData = term.onData((d) => wsc.send({ type: 'pty.input', ptyId, data: b64(d) }));
    const ro = new ResizeObserver(() => {
      fit.fit();
      wsc.send({ type: 'pty.resize', ptyId, cols: term.cols, rows: term.rows });
    });
    ro.observe(boxRef.current!);

    const ta = term.textarea;
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    ta?.addEventListener('focus', onFocus);
    ta?.addEventListener('blur', onBlur);

    // US-8: recolour a live terminal in place on a theme/palette/"keep dark"
    // change — no reopening the PTY, xterm just repaints with the new theme.
    const offAppearance = subscribe(() => {
      term.options.theme = terminalTheme();
    });

    return () => {
      ta?.removeEventListener('focus', onFocus);
      ta?.removeEventListener('blur', onBlur);
      offAppearance();
      offWs();
      offData.dispose();
      ro.disconnect();
      wsc.send({ type: 'pty.close', ptyId });
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [ptyId]);

  // T3: resize the glyphs, refit the grid, tell the pty about its new geometry
  useEffect(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit || term.options.fontSize === fontSize) return;
    term.options.fontSize = fontSize;
    fit.fit();
    wsc.send({ type: 'pty.resize', ptyId, cols: term.cols, rows: term.rows });
  }, [fontSize, ptyId]);

  return (
    <div
      ref={boxRef}
      className={cn(
        'h-full w-full rounded-sm ring-1 transition-[box-shadow,color] duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
        focused ? 'ring-ring' : 'ring-transparent',
      )}
    />
  );
}

export default function TerminalView() {
  const [terms, setTerms] = useState<(TermSession & { mode: string; cwd?: string; resume?: string })[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState<number>(readFontSize);
  const chats = useStore((s) => s.chats);
  const activeChatId = useStore((s) => s.activeChatId);
  const closeChat = useStore((s) => s.closeChat);
  const view = useStore((s) => s.view);
  const terminalRequest = useStore((s) => s.terminalRequest);
  const workspace = useStore((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? null);
  const activeChat = activeChatId ? chats[activeChatId] : null;
  const touch = useMediaQuery(BREAKPOINTS.touch);
  const appearance = useAppearance();
  // `bg-terminal` already follows the theme via --term-bg; the one case it
  // cannot express is "keep the terminal dark inside a light UI", where the
  // wrapper's own background has to stay dark while the chrome around it
  // (the tab strip, the touch-key row) stays light — an inline style, from the
  // same terminalTheme() the terminal itself reads, is the only way to pin it.
  const darkWrapperBg = useMemo(
    () => (appearance.terminalDark && appearance.resolved === 'light' ? terminalTheme(appearance).background : undefined),
    [appearance.terminalDark, appearance.resolved, appearance.palette],
  );

  function add(mode: 'claude' | 'claude-resume' | 'shell' | 'main', label: string, cwd?: string, resume?: string) {
    const ptyId = `t${Date.now()}-${ptyCounter++}`;
    setTerms((t) => [...t, { ptyId, label, mode, cwd, resume }]);
    setActive(ptyId);
  }

  // "Terminal here" (a workspace, a chat's folder): open that tab, once per request.
  const handledRequest = useRef(0);
  useEffect(() => {
    if (view !== 'terminal' || !terminalRequest || terminalRequest.nonce === handledRequest.current) return;
    handledRequest.current = terminalRequest.nonce;
    add(terminalRequest.mode, terminalRequest.label, terminalRequest.cwd);
    // consumed: a later visit with no tabs open auto-attaches ★ claude again
    useStore.getState().consumeTerminalRequest();
  }, [view, terminalRequest]);

  // Auto-attach the always-running claude (tmux "claude-main") the first time the tab is opened.
  // Closing this tab only detaches the viewer — the TUI keeps running on the server.
  useEffect(() => {
    if (view === 'terminal' && terms.length === 0 && !terminalRequest) add('main', 'claude');
  }, [view]);

  useEffect(() => {
    try {
      localStorage.setItem(FONT_KEY, String(fontSize));
    } catch {}
  }, [fontSize]);

  return (
    <div className="h-full flex flex-col">
      <div className="safe-x flex items-center gap-1 px-3 py-1.5 border-b border-border text-sm shrink-0 flex-wrap">
        {terms.map((t) => (
          <span key={t.ptyId} className={cn('flex items-center rounded-md', active === t.ptyId && 'bg-accent')}>
            <button onClick={() => setActive(t.ptyId)} className="tap-row flex items-center gap-1.5 rounded-md px-2.5 py-1">
              <TerminalWindow size={14} weight={t.mode === 'main' ? 'fill' : 'regular'} className="text-muted-foreground" />
              {t.label}
            </button>
            {/* T1: the ✕ on the always-running claude only detaches the viewer —
                the tmux session (and everything it is doing) survives. */}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={() => {
                    setTerms((l) => l.filter((x) => x.ptyId !== t.ptyId));
                    if (active === t.ptyId) setActive(terms[0]?.ptyId ?? null);
                  }}
                  className="px-2 py-1 text-muted-foreground transition-colors duration-[var(--motion-fast)] ease-[var(--motion-ease)] hover:text-destructive active:text-destructive touch:py-2"
                  aria-label={t.mode === 'main' ? `Detach ${t.label} (keeps running)` : `Close ${t.label}`}
                >
                  <X size={14} />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t.mode === 'main' ? 'Detach (keeps running)' : 'Close terminal'}</TooltipContent>
            </Tooltip>
          </span>
        ))}
        <span className="flex-1" />
        {/* T3: 13px is right for exactly one pair of eyes at one viewing distance */}
        <div className="flex shrink-0 items-center rounded-md border border-border">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setFontSize((n) => clampFont(n - 1))}
                disabled={fontSize <= FONT_MIN}
                aria-label="Smaller terminal text"
              >
                <Minus size={12} weight="bold" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Smaller text</TooltipContent>
          </Tooltip>
          <span className="w-6 text-center text-[11px] tabular-nums text-muted-foreground" aria-hidden>
            {fontSize}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setFontSize((n) => clampFont(n + 1))}
                disabled={fontSize >= FONT_MAX}
                aria-label="Larger terminal text"
              >
                <Plus size={12} weight="bold" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Larger text</TooltipContent>
          </Tooltip>
        </div>
        {activeChat?.sessionId && (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              // handoff: a session can't be chat-driven and terminal-attached at once
              const sess = activeChat.sessionId!;
              const cwd = activeChat.cwd;
              closeChat(activeChat.chatId);
              setTimeout(() => add('claude-resume', `claude ${sess.slice(0, 6)}`, cwd, sess), 400);
            }}
            title="Closes the chat stream and re-opens this session in a real terminal"
          >
            <ArrowsLeftRight size={14} />
            attach current chat
          </Button>
        )}
        {!terms.some((t) => t.mode === 'main') && (
          <Button size="xs" variant="secondary" onClick={() => add('main', 'claude')} title="Attach to the always-running claude (survives everything)">
            <TerminalWindow size={14} weight="fill" />
            claude
          </Button>
        )}
        <Button size="xs" variant="secondary" onClick={() => add('claude', workspace ? `claude · ${workspace.name}` : 'claude', workspace?.path)}>
          <Plus size={14} weight="bold" />
          claude
        </Button>
        <Button size="xs" variant="secondary" onClick={() => add('shell', workspace ? workspace.name : 'shell', workspace?.path)}>
          <Plus size={14} weight="bold" />
          shell
        </Button>
      </div>
      {/* §14d: the keys a soft keyboard does not have. Mouse users have a real one. */}
      {touch && active && (
        <div
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card/60 px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="group"
          aria-label="Terminal keys"
        >
          {TOUCH_KEYS.map((k) => (
            <button
              key={k.label}
              // the terminal must keep focus, or the soft keyboard closes on every tap
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => wsc.send({ type: 'pty.input', ptyId: active, data: b64(k.data) })}
              title={k.title}
              aria-label={k.title}
              className="mono h-9 min-w-10 shrink-0 rounded-md border border-border bg-secondary px-2 text-[13px] text-secondary-foreground active:scale-[0.98] active:bg-accent"
            >
              {k.label}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 bg-terminal p-1" style={darkWrapperBg ? { background: darkWrapperBg } : undefined}>
        {/* X3: the shared empty-state shape — this pane was text-only */}
        {terms.length === 0 && (
          <div className="grid h-full place-items-center">
            <EmptyState icon={<TerminalWindow size={32} />} title="No terminal attached">
              Open a <b>claude</b> TUI or a plain <b>shell</b> — identical to SSH.
            </EmptyState>
          </div>
        )}
        {terms.map((t) => (
          <div key={t.ptyId} className={active === t.ptyId ? 'h-full' : 'hidden'}>
            <XTerm ptyId={t.ptyId} mode={t.mode} cwd={t.cwd} resume={t.resume} fontSize={fontSize} />
          </div>
        ))}
      </div>
    </div>
  );
}
