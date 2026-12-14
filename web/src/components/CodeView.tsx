import { useEffect, useRef, useState } from 'react';
import { ArrowClockwise, ArrowSquareOut, CircleNotch, Code, Warning } from '@phosphor-icons/react';
import { api, apiError } from '../api';
import { useStore } from '../store';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

type Status = { phase: 'stopped' | 'starting' | 'downloading' | 'ready'; error: string | null };

/**
 * The Code tab: VS Code itself (its own `serve-web`), served by the console under /code
 * so the frame is same-origin and only a logged-in session reaches it. Claude stays in
 * the Chat tab; "Ask Claude about this" in VS Code drops the selection into that chat.
 * The folder follows the active workspace unless something asked for another one.
 */
export default function CodeView() {
  const codeFolder = useStore((s) => s.codeFolder);
  const workspaces = useStore((s) => s.workspaces);
  const workspace = useStore((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? null);
  const chatCwd = useStore((s) => (s.activeChatId ? s.chats[s.activeChatId]?.cwd ?? null : null));
  const home = useStore((s) => s.home);
  const folder = codeFolder ?? workspace?.path ?? chatCwd ?? home;
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const startSeq = useRef(0);

  // Start VS Code before the frame loads (its first start downloads the server), and say
  // what it is doing meanwhile instead of showing a blank frame.
  useEffect(() => {
    const mine = ++startSeq.current;
    setError(null);
    let poll: ReturnType<typeof setInterval> | null = setInterval(() => {
      api
        .get<Status>('/api/vscode/status')
        .then((s) => mine === startSeq.current && setStatus(s))
        .catch(() => {});
    }, 1500);
    api
      .send('POST', '/api/vscode/start')
      .then(() => mine === startSeq.current && setReady(true))
      .catch((e) => mine === startSeq.current && setError(apiError(e)))
      .finally(() => {
        if (poll) clearInterval(poll);
        poll = null;
      });
    return () => {
      if (poll) clearInterval(poll);
    };
  }, [reloadKey]);

  const src = folder ? `/_vscode/?folder=${encodeURIComponent(folder)}` : '/_vscode/';
  const short = (p: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);
  const choices = [
    ...workspaces.map((w) => ({ label: w.name, path: w.path })),
    ...(chatCwd && !workspaces.some((w) => w.path === chatCwd) ? [{ label: 'This chat’s folder', path: chatCwd }] : []),
  ];

  return (
    <div className="flex h-full flex-col">
      <div className="safe-x flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
        <Code size={15} className="text-muted-foreground" />
        <span className="mono min-w-0 flex-1 truncate text-xs text-muted-foreground" title={folder}>
          {short(folder)}
        </span>
        {choices.length > 1 &&
          choices.map((c) => (
            <button
              key={c.path}
              type="button"
              onClick={() => useStore.getState().openCode(c.path)}
              title={short(c.path)}
              className={cn(
                'rounded-md border px-2 py-1 text-[12px] leading-none',
                c.path === folder ? 'border-primary/50 bg-primary/15 font-semibold' : 'border-border text-muted-foreground hover:bg-accent',
              )}
            >
              {c.label}
            </button>
          ))}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" className="touch:size-8" aria-label="Reload VS Code" onClick={() => setReloadKey((k) => k + 1)}>
              <ArrowClockwise />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Reload VS Code</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              className="touch:h-8"
              onClick={() => window.open(src, 'claude-console-vscode')}
              aria-label="Open VS Code in its own window"
            >
              <ArrowSquareOut />
              <span className="hidden sm:inline">Own window</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Its own window keeps every VS Code shortcut (a browser tab takes some, like Cmd+W)</TooltipContent>
        </Tooltip>
      </div>
      <div className="relative min-h-0 flex-1">
        {error ? (
          <div className="m-auto flex h-full max-w-md flex-col items-center justify-center gap-3 p-6 text-center text-sm">
            <Warning size={22} className="text-destructive" />
            <div>{error}</div>
            {/not found/i.test(error) && (
              <div className="text-muted-foreground">
                Install VS Code (on a Linux server: the standalone VS Code CLI) so the <span className="mono">code</span> command
                exists, or set <span className="mono">[vscode] code_bin</span> in config.ini.
              </div>
            )}
            <Button size="sm" variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
              Try again
            </Button>
          </div>
        ) : !ready ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground" aria-busy="true">
            <CircleNotch size={18} className="animate-spin" />
            {status?.phase === 'downloading'
              ? 'Downloading the VS Code server (first start only, about 600 MB)…'
              : 'Starting VS Code…'}
          </div>
        ) : (
          <iframe
            key={`${reloadKey}:${src}`}
            src={src}
            title="VS Code"
            className="absolute inset-0 h-full w-full border-0 bg-background"
            allow="clipboard-read; clipboard-write"
          />
        )}
      </div>
    </div>
  );
}
