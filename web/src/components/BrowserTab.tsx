import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  ArrowsIn,
  ArrowsOut,
  Desktop,
  Eye,
  EyeSlash,
  Globe,
  Keyboard,
  Monitor,
  SlidersHorizontal,
  X,
} from '@phosphor-icons/react';
import { api } from '../api';
import { useStore } from '../store';
import BetaBadge from './BetaBadge';
import EmptyState from './EmptyState';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

type Mode = 'browser' | 'desktop';
type Quality = 'fast' | 'balanced' | 'high';

/** B1: the keyboard-capture hint is shown once per browser, then never again. */
const HINT_KEY = 'cc.vnc.hint.dismissed';

function readHintDismissed(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === '1';
  } catch {
    return true;
  }
}

const QUALITY_PARAMS: Record<Quality, { quality: number; compression: number }> = {
  fast: { quality: 3, compression: 6 },
  balanced: { quality: 6, compression: 2 },
  high: { quality: 9, compression: 0 },
};

function readPref<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Rebuild the noVNC URL with our viewer options. */
function vncUrl(base: string, opts: { viewOnly: boolean; quality: Quality; fit: boolean }): string {
  const u = new URL(base);
  u.search = '';
  u.searchParams.set('autoconnect', '1');
  u.searchParams.set('reconnect', '1');
  u.searchParams.set('reconnect_delay', '1500');
  u.searchParams.set('resize', opts.fit ? 'scale' : 'off');
  u.searchParams.set('quality', String(QUALITY_PARAMS[opts.quality].quality));
  u.searchParams.set('compression', String(QUALITY_PARAMS[opts.quality].compression));
  if (opts.viewOnly) u.searchParams.set('view_only', '1');
  return u.toString();
}

export default function BrowserTab() {
  const novncUrl = useStore((s) => s.novncUrl);
  const desktopUrl = useStore((s) => s.desktopUrl);
  const setView = useStore((s) => s.setView);
  const [mode, setMode] = useState<Mode>('browser');
  const [desktopOn, setDesktopOn] = useState<boolean | null>(null);
  const [viewOnly, setViewOnly] = useState(false);
  const [fit, setFit] = useState(true);
  const [quality, setQuality] = useState<Quality>(() => readPref<Quality>('cc.vnc.quality', 'balanced'));
  const [frameKey, setFrameKey] = useState(0); // bump to force-reconnect the iframe
  const [fullscreen, setFullscreen] = useState(false);
  const [hintDismissed, setHintDismissed] = useState<boolean>(readHintDismissed);
  const stageRef = useRef<HTMLDivElement>(null);

  function dismissHint() {
    setHintDismissed(true);
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch {}
  }

  useEffect(() => {
    if (mode === 'desktop') {
      void api.get<{ on: boolean }>('/api/settings/desktop').then((r) => setDesktopOn(r.on)).catch(() => setDesktopOn(null));
    }
  }, [mode, frameKey]);

  useEffect(() => {
    try {
      localStorage.setItem('cc.vnc.quality', quality);
    } catch {}
  }, [quality]);

  // Fullscreen API — Esc exits natively; keep our state in sync either way
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen();
  }, []);

  const base = mode === 'browser' ? novncUrl : desktopUrl;
  const ready = mode === 'browser' ? !!novncUrl : !!desktopUrl && desktopOn === true;
  const url = base ? vncUrl(base, { viewOnly, quality, fit }) : null;

  // B2: view-only / quality / fit are the three that make the strip wrap on a
  // laptop — they fold into one dropdown under lg. Reconnect, pop-out and
  // fullscreen stay out in the open at every width.
  const viewControls = (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={() => setViewOnly(!viewOnly)} aria-label="View only">
            {viewOnly ? <EyeSlash size={16} /> : <Eye size={16} />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{viewOnly ? 'View-only (input blocked) — click to control' : 'Controlling — click for view-only'}</TooltipContent>
      </Tooltip>
      <Select value={quality} onValueChange={(v) => setQuality(v as Quality)}>
        <SelectTrigger size="sm" className="h-7 w-28 text-xs" aria-label="Stream quality">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="fast">fast</SelectItem>
          <SelectItem value="balanced">balanced</SelectItem>
          <SelectItem value="high">high quality</SelectItem>
        </SelectContent>
      </Select>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={() => setFit(!fit)} aria-label="Toggle fit">
            <span className="text-[11px] font-semibold">{fit ? 'fit' : '1:1'}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{fit ? 'Scaled to fit — click for 1:1 pixels' : '1:1 pixels — click to scale-to-fit'}</TooltipContent>
      </Tooltip>
    </>
  );

  const controls = (
    <>
      <div className="hidden items-center gap-0.5 lg:flex">{viewControls}</div>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="View options" className="lg:hidden">
                <SlidersHorizontal size={16} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>View options</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuLabel>View</DropdownMenuLabel>
          <DropdownMenuCheckboxItem checked={viewOnly} onCheckedChange={(v) => setViewOnly(v === true)}>
            View only (block input)
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={fit} onCheckedChange={(v) => setFit(v === true)}>
            Scale to fit
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Quality</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={quality} onValueChange={(v) => setQuality(v as Quality)}>
            <DropdownMenuRadioItem value="fast">fast</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="balanced">balanced</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="high">high quality</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={() => setFrameKey((k) => k + 1)} aria-label="Reconnect">
            <ArrowsClockwise size={16} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Reconnect</TooltipContent>
      </Tooltip>
      {url && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button asChild variant="ghost" size="icon-sm" aria-label="Open in new tab">
              <a href={url} target="_blank" rel="noreferrer">
                <ArrowSquareOut size={16} />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Pop out to a new tab</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={toggleFullscreen} aria-label="Fullscreen">
            {fullscreen ? <ArrowsIn size={16} /> : <ArrowsOut size={16} />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}</TooltipContent>
      </Tooltip>
    </>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5">
        <Button variant="ghost" size="sm" onClick={() => setMode('browser')} className={cn(mode === 'browser' && 'bg-accent text-accent-foreground')}>
          <Globe size={14} />
          Claude’s browser
          <BetaBadge className="ml-1" />
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setMode('desktop')} className={cn(mode === 'desktop' && 'bg-accent text-accent-foreground')}>
          <Monitor size={14} />
          Full desktop
          <BetaBadge className="ml-1" />
        </Button>
        <span className="mx-2 hidden text-[11px] text-muted-foreground md:inline">
          {mode === 'desktop' ? 'real screen (:0) — full control' : 'automation browser (Xvfb :99)'}
        </span>
        <div className="ml-auto flex items-center gap-0.5">{ready && controls}</div>
      </div>

      {/* B1: without this, keyboard focus silently moving to the remote screen is
          just a bug as far as the user can tell. */}
      {ready && !hintDismissed && (
        <div className="motion-base animate-in fade-in-0 flex shrink-0 items-center gap-2 border-b border-highlight/30 bg-highlight/10 px-3 py-1.5 text-[12px] text-highlight">
          <Keyboard size={14} className="shrink-0" />
          <span className="min-w-0 flex-1">
            Click the screen to type into it — keyboard goes to the remote screen while this view is focused.
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={dismissHint}
            aria-label="Dismiss hint"
            className="shrink-0 text-highlight hover:bg-highlight/20 hover:text-highlight"
          >
            <X size={12} />
          </Button>
        </div>
      )}

      <div ref={stageRef} className="relative min-h-0 flex-1 bg-black">
        {ready && url ? (
          <>
            <iframe
              key={`${mode}-${frameKey}-${viewOnly}-${quality}-${fit}`}
              src={url}
              className="h-full w-full border-0"
              title={mode === 'browser' ? "Claude's browser (noVNC)" : 'Server desktop (noVNC)'}
              allow="clipboard-read; clipboard-write"
            />
            {fullscreen && (
              // B4: a permanently 40%-opaque strip is invisible over bright content.
              // Full opacity on entry, gone after 2s, back on hover — see .toolbar-autohide.
              <div className="toolbar-autohide absolute top-2 right-2 z-30 flex items-center gap-0.5 rounded-lg border border-border bg-card/90 px-1.5 py-1 backdrop-blur">
                {controls}
              </div>
            )}
          </>
        ) : (
          <div className="grid h-full place-items-center bg-background">
            {/* X3: the shared empty-state shape */}
            {mode === 'desktop' ? (
              <EmptyState
                icon={<Desktop size={32} />}
                title="Desktop control is off"
                action={
                  <Button size="sm" onClick={() => setView('settings')}>
                    Enable in Settings
                  </Button>
                }
              >
                It streams the server’s real screen, so it stays off unless you enable it — and resets to off after a
                reboot.
              </EmptyState>
            ) : (
              <EmptyState icon={<Desktop size={32} />} title="No browser stack">
                Enable “Browser VNC” in Settings, or run
                <span className="mono"> deploy/enable-browser-stack.sh</span> on the server.
              </EmptyState>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
