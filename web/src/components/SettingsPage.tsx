import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  Check,
  CircleNotch,
  Cpu,
  Desktop,
  Eye,
  EyeSlash,
  FloppyDisk,
  HardDrives,
  Info,
  Key,
  Moon,
  PaintBrush,
  PencilSimple,
  Plus,
  ShieldCheck,
  Sun,
  Trash,
  Warning,
} from '@phosphor-icons/react';
import { api, apiError } from '../api';
import type { StorageReport } from '../types';
import BetaBadge from './BetaBadge';
import EmptyState from './EmptyState';
import { RoboCrew } from './Robo';
import { ConfirmDialog } from './ui-dialogs';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { PALETTES, SCENES, setAppearance, useAppearance, type ThemeMode } from '@/lib/appearance';
import { useSaveState } from '@/lib/useSaveState';
import { cn } from '@/lib/utils';

/** Owned by /api/settings/password — the env card must never touch it. */
const HIDDEN_KEY = 'APP_PASSWORD_HASH';
const KEY_RE = /^[A-Z][A-Z0-9_]*$/;
/** Restarting this one takes the page down with it. */
const SELF_UNIT = 'claude-console';

interface EnvKeyRow {
  key: string;
  masked: string;
}

interface ServiceRow {
  unit: string;
  active: boolean;
}

interface StatusInfo {
  appVersion: string;
  claudeVersion: string;
  home: string;
  novncUrl: string | null;
}

function ErrorBar({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Alert variant="destructive" className="items-center">
      <Warning />
      <div className="min-w-0 flex-1 text-sm break-words">{message}</div>
      {onRetry && (
        <Button variant="outline" size="xs" onClick={onRetry} className="shrink-0">
          <ArrowsClockwise size={14} />
          Retry
        </Button>
      )}
    </Alert>
  );
}

function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-8" />
      ))}
    </div>
  );
}

/**
 * ST3: `fc-5…` reads as a truncated string, not as a secret. Password managers
 * show dots plus a short recognisable fragment, so that is what we show.
 *
 * The fragment is whatever the SERVER chose to send (today: the first four
 * characters) — the full value never leaves the machine, so there is nothing
 * else we could reveal.
 */
function maskDots(masked: string): string {
  const frag = masked.replace(/[….]+$/, '').slice(-4);
  return frag ? `••••${frag}` : masked;
}

/** ST1: a card is findable by its icon long before its heading is read. */
function SectionTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <CardTitle className="flex items-center gap-2">
      <span className="text-muted-foreground">{icon}</span>
      {children}
    </CardTitle>
  );
}

/* -------------------------------------------------------------- appearance */

const MODES: { id: ThemeMode; label: string; icon: ReactNode }[] = [
  { id: 'system', label: 'System', icon: <Desktop size={14} /> },
  { id: 'light', label: 'Light', icon: <Sun size={14} /> },
  { id: 'dark', label: 'Dark', icon: <Moon size={14} /> },
];

/** US-6. Device-local, applied on every click — there is nothing here to Save. */
function AppearanceCard() {
  const appearance = useAppearance();

  return (
    <Card>
      <CardHeader>
        <SectionTitle icon={<PaintBrush size={16} />}>Appearance</SectionTitle>
        <CardDescription className="text-muted-foreground/80">Saved in this browser.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div
          role="group"
          aria-label="Theme"
          className="inline-flex rounded-md border border-border [&>button:not(:first-child)]:-ml-px [&>button:first-child]:rounded-r-none [&>button:last-child]:rounded-l-none [&>button:not(:first-child):not(:last-child)]:rounded-none"
        >
          {MODES.map((m) => (
            <Button
              key={m.id}
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={appearance.mode === m.id}
              onClick={() => setAppearance({ mode: m.id })}
              className={cn('border-0 shadow-none', appearance.mode === m.id && 'bg-accent text-accent-foreground')}
            >
              {m.icon}
              {m.label}
            </Button>
          ))}
        </div>

        {/* Each tile sets data-palette on itself, so its swatches ARE the real
            tokens that palette resolves to — no colour table duplicated in TSX.
            data-theme has to be set too: a bare data-palette block only carries
            the DARK half of that palette (see index.css §5.1), so a tile needs
            its own theme attribute for the light/dark split to apply inside it. */}
        <div className="grid gap-2 sm:grid-cols-3">
          {PALETTES.map((p) => (
            <button
              key={p.id}
              type="button"
              data-palette={p.id}
              data-theme={appearance.resolved}
              aria-pressed={appearance.palette === p.id}
              onClick={() => setAppearance({ palette: p.id })}
              className={cn(
                'touch:min-h-11 rounded-lg border border-border bg-background p-3 text-left transition-shadow duration-[var(--motion-fast)]',
                appearance.palette === p.id ? 'ring-2 ring-ring' : 'hover:border-input',
              )}
            >
              <div className="text-sm font-medium text-foreground">{p.name}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{p.blurb}</div>
              <div className="mt-2 flex gap-1" aria-hidden>
                <span className="size-4 rounded-sm border border-border bg-background" />
                <span className="size-4 rounded-sm border border-border bg-card" />
                <span className="size-4 rounded-sm bg-primary" />
                <span className="size-4 rounded-sm bg-highlight" />
              </div>
            </button>
          ))}
        </div>

        <div className="space-y-2 rounded-md border border-border px-3 py-2.5">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">Chat scene</div>
              <div className="text-xs text-muted-foreground">
                Pip, Bolt and Dot move into the chat. They watch you type, wave when you send, tinker while Claude works
                and nap when it is quiet. They never cover the conversation.
              </div>
            </div>
            <RoboCrew size={44} />
          </div>
          <div
            role="group"
            aria-label="Chat scene"
            className="inline-flex rounded-md border border-border [&>button:not(:first-child)]:-ml-px [&>button:first-child]:rounded-r-none [&>button:last-child]:rounded-l-none [&>button:not(:first-child):not(:last-child)]:rounded-none"
          >
            {SCENES.map((s) => (
              <Button
                key={s.id}
                type="button"
                variant="outline"
                size="sm"
                aria-pressed={appearance.scene === s.id}
                onClick={() => setAppearance({ scene: s.id })}
                className={cn('border-0 shadow-none', appearance.scene === s.id && 'bg-accent text-accent-foreground')}
              >
                {s.name}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">Let the crew move</div>
              <div className="text-xs text-muted-foreground">
                Off keeps them perfectly still. Your system's reduce-motion setting always wins.
              </div>
            </div>
            <Switch
              checked={appearance.sceneMotion}
              disabled={appearance.scene !== 'crew'}
              onCheckedChange={(v) => setAppearance({ sceneMotion: v })}
              aria-label="Let the crew move"
            />
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">Keep the terminal dark</div>
            <div className="text-xs text-muted-foreground">
              The chrome follows the theme; the terminal stays on the palette's dark colours.
            </div>
          </div>
          <Switch
            checked={appearance.terminalDark}
            onCheckedChange={(v) => setAppearance({ terminalDark: v })}
            aria-label="Keep the terminal dark"
          />
        </div>
      </CardContent>
    </Card>
  );
}

/* ---------------------------------------------------------------- security */

function SecurityCard() {
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useSaveState();

  async function submit() {
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPw) {
      setError('The two passwords do not match.');
      return;
    }
    // G2: the shared idle → saving → "Saved" machine reports the outcome
    await save.run(async () => {
      try {
        await api.send('POST', '/api/settings/password', { password });
      } catch (e) {
        setError(apiError(e));
        throw e;
      }
      setPassword('');
      setConfirmPw('');
    });
  }

  return (
    <Card>
      <CardHeader>
        <SectionTitle icon={<ShieldCheck size={16} />}>Security</SectionTitle>
        <CardDescription className="text-muted-foreground/80">
          Change the console password. Sessions you are already signed into stay valid.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            <div className="mb-1 text-muted-foreground">New password</div>
            <Input
              type="password"
              value={password}
              autoComplete="new-password"
              onChange={(e) => setPassword(e.target.value)}
              placeholder="at least 8 characters"
            />
          </label>
          <label className="text-sm">
            <div className="mb-1 text-muted-foreground">Confirm password</div>
            <Input
              type="password"
              value={confirmPw}
              autoComplete="new-password"
              onChange={(e) => setConfirmPw(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
              }}
              placeholder="repeat it"
            />
          </label>
        </div>
        {error && <ErrorBar message={error} />}
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void submit()} disabled={save.state === 'saving'} className="font-semibold">
            {save.state === 'saving' ? (
              <CircleNotch size={14} className="animate-spin" />
            ) : save.state === 'saved' ? (
              <Check size={14} weight="bold" />
            ) : (
              <FloppyDisk size={14} />
            )}
            {save.state === 'saved' ? 'Saved' : 'Update password'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ---------------------------------------------------------------- api keys */

function EnvKeyDialog({
  initialKey,
  isNew,
  onClose,
  onSaved,
}: {
  initialKey: string;
  isNew: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [key, setKey] = useState(initialKey);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    if (!KEY_RE.test(key)) {
      setError('Key must be UPPER_SNAKE_CASE — A–Z, 0–9 and _, starting with a letter.');
      return;
    }
    if (key === HIDDEN_KEY) {
      setError('Use the Security card to change the password.');
      return;
    }
    if (value === '') {
      setError('Value is required.');
      return;
    }
    setBusy(true);
    try {
      await api.send('PUT', '/api/settings/env', { key, value });
      onSaved();
      onClose();
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent aria-describedby={undefined} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{isNew ? 'Add key' : `Edit ${initialKey}`}</DialogTitle>
        </DialogHeader>
        {isNew && (
          <label className="text-sm">
            <div className="mb-1 text-muted-foreground">Key</div>
            <Input
              value={key}
              onChange={(e) => setKey(e.target.value.toUpperCase())}
              placeholder="FIRECRAWL_API_KEY"
              autoComplete="off"
              spellCheck={false}
              className="mono"
            />
          </label>
        )}
        <label className="text-sm">
          <div className="mb-1 text-muted-foreground">Value</div>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
            placeholder={isNew ? 'secret value' : 'new value (the old one is never shown)'}
            autoComplete="off"
            spellCheck={false}
            className="mono"
          />
        </label>
        {error && <ErrorBar message={error} />}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={busy} className="font-semibold">
            {busy ? <CircleNotch size={14} className="animate-spin" /> : <FloppyDisk size={14} />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ApiKeysCard() {
  const [rows, setRows] = useState<EnvKeyRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ key: string; isNew: boolean } | null>(null);
  /** S6: deleting a key used to be a native `confirm()`. */
  const [deleting, setDeleting] = useState<string | null>(null);
  const deletingKey = useRef('');
  if (deleting) deletingKey.current = deleting;
  /** ST3: hold-to-reveal — which row is being held, if any. */
  const [revealed, setRevealed] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await api.get<EnvKeyRow[]>('/api/settings/env'));
    } catch (e) {
      setError(apiError(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function remove(key: string) {
    try {
      await api.send('DELETE', '/api/settings/env', { key });
      await load();
    } catch (e) {
      setError(apiError(e));
    }
  }

  return (
    <Card>
      <CardHeader>
        <SectionTitle icon={<Key size={16} />}>API keys</SectionTitle>
        <CardDescription className="text-muted-foreground/80">
          Key/value pairs from <span className="mono">~/.config/claude-console/env</span>. Values are masked; saving
          replaces them outright.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <ErrorBar message={error} onRetry={() => void load()} />
        ) : rows === null ? (
          <SkeletonRows count={4} />
        ) : (
          <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
            {rows.map((r) => (
              <div key={r.key} className="flex items-center gap-2 px-3 py-1.5">
                <span className="mono min-w-0 flex-1 truncate text-[13px]">{r.key}</span>
                {/* ST3: dots by default, the server's fragment while the Eye is held */}
                <span className="mono shrink-0 text-xs text-muted-foreground">
                  {revealed === r.key ? r.masked : maskDots(r.masked)}
                </span>
                {r.key === HIDDEN_KEY ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground">managed above</span>
                ) : (
                  <>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Reveal ${r.key}`}
                          onPointerDown={() => setRevealed(r.key)}
                          onPointerUp={() => setRevealed(null)}
                          onPointerLeave={() => setRevealed(null)}
                          onPointerCancel={() => setRevealed(null)}
                          onBlur={() => setRevealed(null)}
                        >
                          {revealed === r.key ? <EyeSlash size={14} /> : <Eye size={14} />}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Hold to reveal — full values are never sent to the browser</TooltipContent>
                    </Tooltip>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setEditing({ key: r.key, isNew: false })}
                      aria-label={`Edit ${r.key}`}
                    >
                      <PencilSimple size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setDeleting(r.key)}
                      aria-label={`Delete ${r.key}`}
                      className="hover:text-destructive"
                    >
                      <Trash size={14} />
                    </Button>
                  </>
                )}
              </div>
            ))}
            {/* X3: the shared empty-state shape */}
            {rows.length === 0 && <EmptyState compact icon={<Key size={20} />} title="no keys set yet" />}
          </div>
        )}
        <div className="flex items-center gap-3">
          <Button size="sm" variant="secondary" onClick={() => setEditing({ key: '', isNew: true })}>
            <Plus size={14} weight="bold" />
            Add key
          </Button>
          <span className="text-xs text-muted-foreground">
            Changes to keys used by MCP servers apply to new sessions.
          </span>
        </div>
      </CardContent>
      {editing && (
        <EnvKeyDialog
          initialKey={editing.key}
          isNew={editing.isNew}
          onClose={() => setEditing(null)}
          onSaved={() => void load()}
        />
      )}
      {/* S6 */}
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete ${deletingKey.current}?`}
        description="The line is removed from ~/.config/claude-console/env. Sessions and MCP servers already running keep the value they started with."
        confirmLabel="Delete"
        onConfirm={() => deleting && void remove(deleting)}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
      />
    </Card>
  );
}

/* ------------------------------------------------------- services & browser */

function ServicesCard() {
  const [services, setServices] = useState<ServiceRow[] | null>(null);
  const [vncOn, setVncOn] = useState<boolean | null>(null);
  const [desktopOn, setDesktopOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vncBusy, setVncBusy] = useState(false);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [pendingUnit, setPendingUnit] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [svc, vnc, desk] = await Promise.all([
        api.get<ServiceRow[]>('/api/settings/services'),
        api.get<{ on: boolean }>('/api/settings/vnc'),
        api.get<{ on: boolean }>('/api/settings/desktop').catch(() => ({ on: false })),
      ]);
      setServices(svc);
      setVncOn(vnc.on);
      setDesktopOn(desk.on);
    } catch (e) {
      setError(apiError(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleVnc(on: boolean) {
    setVncOn(on); // optimistic — the refetch below is the source of truth
    setVncBusy(true);
    setError(null);
    try {
      const res = await api.send<{ ok: boolean; on: boolean }>('POST', '/api/settings/vnc', { on });
      setVncOn(res.on);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setVncBusy(false);
      void load();
    }
  }

  async function toggleDesktop(on: boolean) {
    setDesktopOn(on);
    setDesktopBusy(true);
    setError(null);
    try {
      const res = await api.send<{ ok: boolean; on: boolean }>('POST', '/api/settings/desktop', { on });
      setDesktopOn(res.on);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setDesktopBusy(false);
      void load();
    }
  }

  async function restart(unit: string) {
    setPendingUnit(unit);
    setError(null);
    // restarting ourselves kills the connection mid-request, so schedule the
    // reload up front and ignore the (never arriving) response
    const isSelf = unit === SELF_UNIT;
    if (isSelf) {
      setNotice('Restarting the console — this page reloads in a few seconds…');
      setTimeout(() => location.reload(), 3000);
    }
    try {
      await api.send('POST', '/api/settings/services', { unit, action: 'restart' });
      if (!isSelf) await load();
    } catch (e) {
      if (!isSelf) setError(apiError(e));
    } finally {
      setPendingUnit(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <SectionTitle icon={<Cpu size={16} />}>Services &amp; browser</SectionTitle>
        <CardDescription className="text-muted-foreground/80">
          systemd --user units behind the console, the headless browser and the VNC stack.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {notice && (
          <Alert className="border-highlight/40 bg-highlight/10 text-highlight">
            <CircleNotch className="animate-spin" />
            <div className="text-sm">{notice}</div>
          </Alert>
        )}
        {error && <ErrorBar message={error} onRetry={() => void load()} />}

        <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-sm font-medium">
              Browser VNC
              <BetaBadge />
            </div>
            <div className="text-xs text-muted-foreground">Watch Claude’s automation browser (xvfb + x11vnc + noVNC on :6080).</div>
          </div>
          {vncBusy && <CircleNotch size={14} className="shrink-0 animate-spin text-muted-foreground" />}
          <Switch
            checked={vncOn === true}
            disabled={vncOn === null || vncBusy}
            onCheckedChange={(v) => void toggleVnc(v)}
            aria-label="VNC stack"
          />
        </div>

        <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-sm font-medium">
              Desktop control
              <BetaBadge />
            </div>
            <div className="text-xs text-muted-foreground">
              Streams the server’s REAL screen (:0) to the Browser tab — full computer control. Resets to off after a
              reboot.
            </div>
          </div>
          {desktopBusy && <CircleNotch size={14} className="shrink-0 animate-spin text-muted-foreground" />}
          <Switch
            checked={desktopOn === true}
            disabled={desktopOn === null || desktopBusy}
            onCheckedChange={(v) => void toggleDesktop(v)}
            aria-label="Desktop control"
          />
        </div>

        {services === null && !error && <SkeletonRows count={5} />}
        {services !== null && (
          <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
            {services.map((s) => (
              <div key={s.unit} className="flex items-center gap-2 px-3 py-1.5">
                <span className="mono min-w-0 flex-1 truncate text-[13px]">{s.unit}</span>
                <Badge
                  variant={s.active ? 'default' : 'outline'}
                  className={cn('shrink-0', !s.active && 'border-destructive/40 text-destructive')}
                >
                  {s.active ? 'active' : 'inactive'}
                </Badge>
                {/* ST2: restarting the console takes everyone's page with it —
                    that button has to look different from the harmless ones. */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant={s.unit === SELF_UNIT ? 'outline' : 'ghost'}
                      size="icon-sm"
                      onClick={() => void restart(s.unit)}
                      disabled={pendingUnit === s.unit}
                      aria-label={
                        s.unit === SELF_UNIT ? 'Restart the console app (page will reload)' : `Restart ${s.unit}`
                      }
                      className={cn(s.unit === SELF_UNIT && 'text-destructive hover:text-destructive')}
                    >
                      {pendingUnit === s.unit ? (
                        <CircleNotch size={14} className="animate-spin" />
                      ) : (
                        <ArrowsClockwise size={14} />
                      )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {s.unit === SELF_UNIT ? 'Restarts the console app (page will reload)' : `Restart ${s.unit}`}
                  </TooltipContent>
                </Tooltip>
              </div>
            ))}
          </div>
        )}
        <div className="text-xs text-muted-foreground">
          Restarting <span className="mono">{SELF_UNIT}</span> drops this connection — the page reloads itself a few
          seconds later.
        </div>
      </CardContent>
    </Card>
  );
}

/* ----------------------------------------------------------------- storage */

function bytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(n >= 100 * 1024 ** 2 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** When the monthly run is next due, from the server's day-of-month and hour. */
function nextRun(m: StorageReport['maintenance']): string {
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const doneThisMonth = m.last?.month === thisMonth && m.last.status === 'done';
  const due = new Date(now.getFullYear(), now.getMonth() + (doneThisMonth ? 1 : 0), m.day, m.hour);
  return due.getTime() <= now.getTime() ? 'due now — it runs once no chat is mid-answer' : `${day(due.getTime())}, ${String(m.hour).padStart(2, '0')}:00`;
}

function StorageCard() {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const running = report?.maintenance.running ?? false;

  const load = useCallback(async (fresh = false) => {
    setError(null);
    try {
      setReport(await api.get<StorageReport>(`/api/storage${fresh ? '?fresh=1' : ''}`));
    } catch (e) {
      setError(apiError(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // a run takes seconds to a minute: follow it until it is over, then show the new sizes
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [running, load]);

  async function runNow() {
    setStarting(true);
    setNotice(null);
    try {
      await api.send('POST', '/api/maintenance/run');
      await load();
    } catch (e) {
      setNotice(apiError(e)); // a refusal (a chat is mid-answer) is not a failure
    } finally {
      setStarting(false);
    }
  }

  const rows: { label: string; value: string; detail: string }[] = report
    ? [
        {
          label: 'Chat history',
          value: bytes(report.database.bytes),
          detail: `${report.database.chats.toLocaleString()} chats${report.database.archived ? ` (${report.database.archived} archived)` : ''} in console.db`,
        },
        {
          label: 'Claude Code sessions',
          value: bytes(report.transcripts.bytes),
          detail: `${report.transcripts.files.toLocaleString()} files in ~/.claude/projects, kept ${report.transcripts.retentionDays.toLocaleString()} days`,
        },
        {
          label: 'Automated runs',
          value: bytes(report.transcripts.automated.bytes),
          detail: `${report.transcripts.automated.files.toLocaleString()} news and briefing sessions, archived after 30 days; new runs no longer save one`,
        },
        { label: 'Search index', value: bytes(report.searchIndex.bytes), detail: 'rebuilt from the two above if deleted' },
        { label: 'Uploads', value: bytes(report.uploads.bytes), detail: `${report.uploads.files.toLocaleString()} files attached to chats` },
        { label: 'Raw event log', value: bytes(report.streamDump.bytes), detail: 'rotated, then compressed into the archive' },
        {
          label: 'Database backup',
          value: bytes(report.backup.bytes),
          detail: report.backup.at ? `taken ${day(report.backup.at)}, replaced by each run` : 'none yet',
        },
        { label: 'Archive', value: bytes(report.archive.bytes), detail: `${report.archive.files.toLocaleString()} files in ${report.archive.dir}` },
      ]
    : [];
  const last = report?.maintenance.last;

  return (
    <Card>
      <CardHeader>
        <SectionTitle icon={<HardDrives size={16} />}>Storage</SectionTitle>
        <CardDescription className="text-muted-foreground/80">
          What the console keeps on the server. Maintenance backs up the database, compacts it and moves old files to
          the archive. It deletes nothing and makes no model calls.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <ErrorBar message={error} onRetry={() => void load()} />
        ) : report === null ? (
          <SkeletonRows count={4} />
        ) : (
          <>
            <dl className="space-y-1.5 text-sm">
              {rows.map((r) => (
                <div key={r.label} className="flex items-baseline gap-3">
                  <dt className="w-40 shrink-0 text-muted-foreground">{r.label}</dt>
                  <dd className="w-20 shrink-0 text-right tabular-nums">{r.value}</dd>
                  <dd className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={r.detail}>
                    {r.detail}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3 text-sm">
              <div className="min-w-0 flex-1 text-muted-foreground">
                {running ? (
                  'Maintenance is running…'
                ) : (
                  <>
                    Last run:{' '}
                    {last
                      ? last.status === 'failed'
                        ? `failed on ${day(last.started_at)}${last.error ? ` (${last.error})` : ''}`
                        : day(last.finished_at ?? last.started_at)
                      : 'never'}
                    {report.maintenance.enabled ? ` · next: ${nextRun(report.maintenance)}` : ' · the monthly schedule is off'}
                  </>
                )}
              </div>
              <Button variant="outline" size="sm" onClick={() => void runNow()} disabled={running || starting} className="shrink-0">
                {running || starting ? <CircleNotch size={14} className="animate-spin" /> : <ArrowsClockwise size={14} />}
                Run maintenance now
              </Button>
            </div>
            {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------- about */

function AboutCard() {
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setStatus(await api.get<StatusInfo>('/api/status'));
    } catch (e) {
      setError(apiError(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader>
        <SectionTitle icon={<Info size={16} />}>About</SectionTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <ErrorBar message={error} onRetry={() => void load()} />
        ) : status === null ? (
          <SkeletonRows count={2} />
        ) : (
          <dl className="space-y-1.5 text-sm">
            <div className="flex gap-3">
              <dt className="w-32 shrink-0 text-muted-foreground">Console</dt>
              <dd className="mono min-w-0 truncate">v{status.appVersion}</dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-32 shrink-0 text-muted-foreground">Claude CLI</dt>
              <dd className="mono min-w-0 truncate">{status.claudeVersion}</dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-32 shrink-0 text-muted-foreground">Home</dt>
              <dd className="mono min-w-0 truncate">{status.home}</dd>
            </div>
          </dl>
        )}
        {status?.novncUrl && (
          <a
            href={status.novncUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm text-accent-foreground underline underline-offset-2"
          >
            <ArrowSquareOut size={14} />
            Open noVNC
          </a>
        )}
      </CardContent>
    </Card>
  );
}

export default function SettingsPage() {
  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="mx-auto max-w-2xl space-y-4 pb-10">
        <h1 className="serif text-xl font-semibold tracking-tight">Settings</h1>
        <AppearanceCard />
        <SecurityCard />
        <ApiKeysCard />
        <ServicesCard />
        <StorageCard />
        <AboutCard />
      </div>
    </div>
  );
}
