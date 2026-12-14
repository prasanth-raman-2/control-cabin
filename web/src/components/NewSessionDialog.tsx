import { modelLabel } from '@/lib/labels';
import { useEffect, useMemo, useState } from 'react';
import { ArrowUUpLeft, Folder, PlayCircle } from '@phosphor-icons/react';
import { api } from '../api';
import { useStore } from '../store';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

/** Radix Select forbids empty item values — these stand in for "" (from settings). */
const DEFAULT_MODEL = '__default';
const SETTINGS_EFFORT = '__settings';

const MODEL_CHOICES = ['claude-opus-5-5', 'claude-fable-5-2', 'opus', 'opus[1m]', 'fable', 'sonnet', 'haiku'];
const EFFORT_CHOICES = ['low', 'medium', 'high', 'xhigh', 'max'];

function shortenHome(p: string): string {
  return p.replace(/^\/home\/[^/]+/, '~');
}

export default function NewSessionDialog({ onClose, initialPath }: { onClose: () => void; initialPath?: string }) {
  const newChat = useStore((s) => s.newChat);
  const projects = useStore((s) => s.projects);
  const defaults = useStore((s) => s.chatDefaults);
  const [dir, setDir] = useState<{ path: string; parent: string | null; roots?: string[]; dirs: string[] }>({
    path: '',
    parent: null,
    dirs: [],
  });
  // the console's own defaults (config.ini) are what a new chat starts with — the
  // dialog only exists to override them for this one session
  const [model, setModel] = useState(defaults.model);
  const [mode, setMode] = useState(defaults.permissionMode || 'default');
  const [effort, setEffort] = useState(defaults.effort);
  const recent = useMemo(() => projects.map((p) => p.path).filter((p): p is string => !!p).slice(0, 5), [projects]);

  async function browse(p?: string) {
    try {
      setDir(await api.get(`/api/fs/dirs${p ? `?path=${encodeURIComponent(p)}` : ''}`));
    } catch (e) {
      // a workspace folder that was moved or deleted: fall back to home, never a dead dialog
      if (p) await browse();
      else throw e;
    }
  }
  useEffect(() => {
    // a workspace is active: start the folder picker inside it
    void browse(initialPath);
  }, []);

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent aria-describedby={undefined} className="gap-3 sm:max-w-[540px]">
        <DialogHeader>
          <DialogTitle>New session</DialogTitle>
        </DialogHeader>

        {/* the server's allowed roots — $HOME and /tmp by default, so a scratch
            directory Claude just created is one tap away */}
        {(dir.roots?.length ?? 0) > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {dir.roots!.map((r) => (
              <button
                key={r}
                onClick={() => void browse(r)}
                className={cn(
                  'rounded-md border px-2 py-1 text-xs transition-colors active:bg-accent touch:min-h-9 touch:px-3',
                  dir.path === r ? 'border-ring bg-accent text-accent-foreground' : 'border-border bg-card hover:bg-accent',
                )}
              >
                {shortenHome(r) === '~' ? 'home' : shortenHome(r)}
              </button>
            ))}
          </div>
        )}

        {recent.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {recent.map((p) => (
              <button
                key={p}
                onClick={() => void browse(p)}
                className={cn(
                  'rounded-md border px-2 py-1 text-xs transition-colors active:bg-accent touch:min-h-9 touch:px-3',
                  dir.path === p
                    ? 'border-ring bg-accent text-accent-foreground'
                    : 'border-border bg-secondary hover:bg-accent',
                )}
              >
                {shortenHome(p)}
              </button>
            ))}
          </div>
        )}

        <div className="text-sm">
          <div className="mb-1 text-muted-foreground">Working directory</div>
          <div className="mono mb-1 truncate rounded-md border border-border bg-background px-2 py-1.5 text-[13px]">
            {shortenHome(dir.path) || '…'}
          </div>
          <ScrollArea className="h-40 rounded-md border border-border bg-background/60">
            {dir.parent && (
              <button
                className="tap-row flex w-full items-center gap-1.5 px-2 py-1 text-left text-muted-foreground"
                onClick={() => browse(dir.parent!)}
              >
                <ArrowUUpLeft size={14} className="shrink-0" />
                ..
              </button>
            )}
            {dir.dirs.map((d) => (
              <button
                key={d}
                className="tap-row flex w-full items-center gap-1.5 px-2 py-1 text-left"
                onClick={() => browse(`${dir.path}/${d}`)}
              >
                <Folder size={14} className="shrink-0 text-muted-foreground" />
                <span className="truncate">{d}/</span>
              </button>
            ))}
          </ScrollArea>
        </div>

        {/* §14c: three selects side by side need ~500px — they stack under sm */}
        <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <label>
            <div className="mb-1 text-muted-foreground">Model</div>
            <Select value={model || DEFAULT_MODEL} onValueChange={(v) => setModel(v === DEFAULT_MODEL ? '' : v)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_MODEL}>from settings.json</SelectItem>
                {[...new Set([...MODEL_CHOICES, model].filter(Boolean))].map((m) => (
                  <SelectItem key={m} value={m}>
                    {modelLabel(m)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label>
            <div className="mb-1 text-muted-foreground">Permission mode</div>
            <Select value={mode} onValueChange={setMode}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">default (ask)</SelectItem>
                <SelectItem value="acceptEdits">acceptEdits</SelectItem>
                <SelectItem value="plan">plan</SelectItem>
                <SelectItem value="auto">auto (safety check)</SelectItem>
                <SelectItem value="dontAsk">dontAsk (deny prompts)</SelectItem>
                <SelectItem value="bypassPermissions">bypassPermissions</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label>
            <div className="mb-1 text-muted-foreground">Effort</div>
            <Select
              value={effort || SETTINGS_EFFORT}
              onValueChange={(v) => setEffort(v === SETTINGS_EFFORT ? '' : v)}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SETTINGS_EFFORT}>from settings.json</SelectItem>
                {EFFORT_CHOICES.map((e) => (
                  <SelectItem key={e} value={e}>
                    {e}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        </div>
        {mode === 'bypassPermissions' && (
          <p className="text-xs text-destructive">
            bypass: Claude runs every tool — edits, shell, network — without asking.
          </p>
        )}

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              // '' is meaningful (defer to settings.json), so pass the values as they are
              newChat(dir.path, { model, permissionMode: mode, effort });
              onClose();
            }}
            disabled={!dir.path}
            className="font-semibold"
          >
            <PlayCircle size={16} weight="fill" />
            Start chat
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
