import { useEffect, useMemo, useRef, useState } from 'react';
import { Brain, Code, FolderOpen, MagnifyingGlass, CircleNotch, Copy, DownloadSimple, GitDiff, Info, Key, Lightning, Paperclip, PaperPlaneRight, Stop, TerminalWindow, Warning, X } from '@phosphor-icons/react';
import { useStore } from '../store';
import { useShallow } from 'zustand/react/shallow';
import EmptyState from './EmptyState';
import Robo, { RoboCrew } from './Robo';
import FilePanel from './FilePanel';
import Message, { Markdown } from './Message';
import BranchActions, { branchPoints, lastPrompt } from './BranchActions';
import ChatStatusBar from './ChatStatusBar';
import { ChatScene, ScenePeek, usePaneTier } from './ChatScene';
import TaskChecklist from './TaskChecklist';
import McpStatus from './McpStatus';
import PermissionPrompt from './PermissionPrompt';
import QuestionCard, { questionsOf } from './QuestionCard';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppearance } from '@/lib/appearance';
import { modelLabel } from '@/lib/labels';
import { cn } from '@/lib/utils';
import type { ChatState } from '../types';

/** Placeholder only: the real list arrives from the CLI as `chat.meta` a second or
 *  two after the session spawns, and always wins. Keep these aliases in step with
 *  `/model` so a just-opened chat never shows a model the CLI no longer offers. */
const MODEL_OPTIONS = [
  { value: '', label: 'default (settings)' },
  { value: 'claude-opus-5-5', label: 'opus 5.5' },
  { value: 'opus', label: 'opus (latest)' },
  { value: 'opus[1m]', label: 'opus (1M context)' },
  { value: 'claude-fable-5-2', label: 'fable 5.2' },
  { value: 'fable', label: 'fable (latest)' },
  { value: 'sonnet', label: 'sonnet' },
  { value: 'haiku', label: 'haiku' },
];

const PERM_MODE_OPTIONS: { value: string; label: string; danger?: boolean }[] = [
  { value: 'default', label: 'manual (ask)' },
  { value: 'acceptEdits', label: 'auto-edits' },
  { value: 'auto', label: 'auto (safety check)' },
  { value: 'dontAsk', label: 'don’t ask (deny prompts)' },
  { value: 'plan', label: 'plan mode' },
  { value: 'bypassPermissions', label: 'bypass', danger: true },
];

/** What Claude Code says when it cannot answer: its own limit replies ("You've hit your
 *  session limit · resets 3pm"), the 3-minute stall notice, an expired login. */
const BLOCKED_RE =
  /hit your (session|usage|weekly) limit|\b(session|usage|rate) limit\b|limit (reached|exceeded)|No output for 3 minutes|OAuth session expired|Failed to authenticate/i;

const DRAFTS_KEY = 'cc.drafts';
function readDrafts(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}
function readDraft(chatId: string): string {
  return readDrafts()[chatId] ?? '';
}
function writeDraft(chatId: string, text: string): void {
  try {
    const all = readDrafts();
    // delete then set: the chat being typed in becomes the newest, so it is never the one evicted
    delete all[chatId];
    if (text.trim()) all[chatId] = text;
    // keep the newest 50 — old chats' half-typed messages are not worth unbounded storage
    const ids = Object.keys(all);
    for (const id of ids.slice(0, Math.max(0, ids.length - 50))) delete all[id];
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
  } catch {}
}

/** Offer "Continue with API" only when Claude Code is stuck — never on a healthy chat. */
function offerApi(chat: ChatState): boolean {
  if (chat.viaApi) return false;
  if (chat.notice && BLOCKED_RE.test(chat.notice)) return true; // a stall: the turn is still "running"
  if (chat.running) return false;
  if (chat.error) return true;
  // only the CLI's own reply counts: a real answer may well mention a "rate limit"
  const last = [...chat.items].reverse().find((it) => it.kind === 'text' || it.kind === 'user');
  return !!last && last.kind === 'text' && !!last.synthetic && BLOCKED_RE.test(last.text);
}

/** Reasoning effort. `claude --effort <level>`; "settings" leaves it to settings.json.
 *  It is a spawn-time flag, so changing it respawns the session (history is resumed). */
const EFFORT_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'effort: settings' },
  { value: 'low', label: 'effort: low' },
  { value: 'medium', label: 'effort: medium' },
  { value: 'high', label: 'effort: high' },
  { value: 'xhigh', label: 'effort: xhigh' },
  { value: 'max', label: 'effort: max' },
];

/** Radix Select forbids empty item values — these stand in for "" and "unknown current". */
const DEFAULT_MODEL = '__default';
const CURRENT_MODEL = '__current';
const SETTINGS_EFFORT = '__settings';

const SLASH_RE = /^\/[a-zA-Z0-9:_-]*$/;

/** CP3: the key hints are training wheels — counted here, dropped after 3 sends. */
const HINTS_KEY = 'cc.composer.hints';
const HINTS_AFTER = 3;

function readSendCount(): number {
  try {
    return Number(localStorage.getItem(HINTS_KEY) ?? '0') || 0;
  } catch {
    return 0;
  }
}

interface Attachment {
  path: string;
  name: string;
  size: number;
}

/**
 * X1: a stored chat used to open as a blank pane while its events were fetched
 * and replayed. Three message-shaped blocks (right/left/left) hold the space.
 */
function TranscriptSkeleton() {
  return (
    <div className="space-y-4 py-2" aria-hidden>
      <div className="flex justify-end">
        <Skeleton className="h-14 w-[60%] rounded-xl rounded-br-sm" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-[85%]" />
        <Skeleton className="h-3.5 w-[70%]" />
        <Skeleton className="h-3.5 w-[45%]" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-[78%]" />
        <Skeleton className="h-3.5 w-[52%]" />
      </div>
    </div>
  );
}

export default function ChatView({ chatId }: { chatId?: string } = {}) {
  const { chats, selectedChatId, sendMessage, interrupt, setChatModel, setPermMode, setEffort, panelOpen,
    fallback, continueViaApi, setViaApi } = useStore(
    useShallow((s) => ({ chats: s.chats, selectedChatId: s.activeChatId, sendMessage: s.sendMessage,
      interrupt: s.interrupt, setChatModel: s.setChatModel, setPermMode: s.setPermMode,
      setEffort: s.setEffort, panelOpen: s.panelOpen, fallback: s.fallback,
      continueViaApi: s.continueViaApi, setViaApi: s.setViaApi })),
  );
  const activeChatId = chatId ?? selectedChatId;
  const chat = activeChatId ? chats[activeChatId] : null;
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [cmdSelected, setCmdSelected] = useState(0);
  const [cmdDismissed, setCmdDismissed] = useState(false);
  /** bumped on every successful upload — remounts the paperclip so the flash replays (CP1) */
  const [uploadFlash, setUploadFlash] = useState(0);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [sendCount, setSendCount] = useState<number>(readSendCount);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stickBottom = useRef(true);
  const searchTarget = chat?.searchTarget;

  // Drafts are per chat: switching chats keeps what was typed in each, across reloads too.
  const draftFor = useRef<string | null>(null);
  useEffect(() => {
    const id = chat?.chatId ?? null;
    if (id === draftFor.current) return;
    draftFor.current = id;
    setDraft(id ? readDraft(id) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.chatId]);
  useEffect(() => {
    if (draftFor.current) writeDraft(draftFor.current, draft);
  }, [draft]);

  const items = chat?.items;
  const points = useMemo(() => branchPoints(items ?? []), [items]);
  const retryPrompt = useMemo(() => lastPrompt(points), [points]);

  // an "edit" branch opens with the message to rework already in the composer
  const prefill = chat?.prefill;
  useEffect(() => {
    if (!prefill || !chat) return;
    // a VS Code selection adds to what is being typed; an edit branch replaces it
    setDraft((d) => (prefill.append && d.trim() ? `${d.replace(/\s+$/, '')}\n\n${prefill.text}` : prefill.text));
    useStore.getState().clearPrefill(chat.chatId);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.nonce]);
  const searchIndex = searchTarget ? chat!.items.findIndex((item) =>
    (item.kind === 'user' || item.kind === 'text') && item.text.toLocaleLowerCase().includes(searchTarget.text.toLocaleLowerCase()),
  ) : -1;

  const slashMatch = SLASH_RE.test(draft);
  const cmdPrefix = slashMatch ? draft.slice(1).toLowerCase() : '';
  const cmdMatches =
    slashMatch && chat
      ? chat.commands.filter((c) => c.name.toLowerCase().startsWith(cmdPrefix)).slice(0, 8)
      : [];
  const cmdOpen = slashMatch && !cmdDismissed && cmdMatches.length > 0;
  const cmdSelectedSafe = Math.min(cmdSelected, cmdMatches.length - 1);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [chat?.items.length, chat?.live, chat?.perms.length, chat?.thinkingLive]);

  useEffect(() => {
    if (searchIndex < 0 || !searchTarget) return;
    stickBottom.current = false;
    scrollRef.current?.querySelector(`[data-search-index="${searchIndex}"]`)?.scrollIntoView({ block: 'center' });
  }, [activeChatId, searchIndex, searchTarget?.nonce, chat?.replaying]);

  useEffect(() => {
    inputRef.current?.focus();
    setAttachments([]);
    setCopiedField(null);
  }, [activeChatId]);

  useEffect(() => {
    setCmdDismissed(false);
    setCmdSelected(0);
  }, [draft]);

  // The robot crew (ChatScene.tsx): the stage's width picks its tier; a successful send bumps sendTick.
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const tier = usePaneTier(stageEl);
  const [sendTick, setSendTick] = useState(0);
  const { scene } = useAppearance();

  if (!chat)
    return (
      <div className="flex h-full">
        <div className="grid min-w-0 flex-1 place-items-center">
          {/* X3: the shared empty-state shape */}
          <EmptyState icon={<RoboCrew size={76} />} title="The crew is ready">
            Hit <span className="font-medium text-primary">+ New</span> for a fresh session, or resume one from the
            sidebar.
          </EmptyState>
        </div>
        {panelOpen && <FilePanel />}
      </div>
    );

  async function uploadFiles(files: FileList | File[]) {
    const list = [...files];
    if (list.length === 0) return;
    setUploading(true);
    try {
      const fd = new FormData();
      for (const f of list) fd.append('files', f, f.name || 'pasted.png');
      const res = await fetch('/api/upload', { method: 'POST', body: fd, credentials: 'same-origin' });
      if (!res.ok) throw new Error(await res.text());
      const data = (await res.json()) as { files: Attachment[] };
      setAttachments((a) => [...a, ...data.files]);
      setUploadFlash((n) => n + 1);
    } catch (e) {
      console.warn('upload failed', e);
    } finally {
      setUploading(false);
      inputRef.current?.focus();
    }
  }

  async function copyField(field: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField((f) => (f === field ? null : f)), 1200);
    } catch {}
  }

  /** true when the message went out (sent, or queued behind a running turn) */
  function submit(): boolean {
    const text = draft.trim();
    if ((!text && attachments.length === 0) || !chat) return false;
    let message = text || 'See the attached files.';
    if (attachments.length) {
      message += `\n\nAttached files (read them from these paths):\n${attachments.map((a) => `- ${a.path}`).join('\n')}`;
    }
    if (!sendMessage(chat.chatId, message)) return false;
    setSendTick((n) => n + 1);
    if (sendCount < HINTS_AFTER) {
      const next = sendCount + 1;
      setSendCount(next);
      try {
        localStorage.setItem(HINTS_KEY, String(next));
      } catch {}
    }
    setDraft('');
    setAttachments([]);
    stickBottom.current = true;
    inputRef.current?.focus();
    return true;
  }

  /** Stop & send: queue the message, then interrupt — a queued message survives the
   *  interrupt, so Claude drops what it was doing and answers this next. */
  function stopAndSend() {
    if (!chat || chat.viaApi) return;
    if (submit()) interrupt(chat.chatId);
  }

  function pickCommand(name: string) {
    setDraft(`/${name} `);
    setCmdDismissed(false);
    inputRef.current?.focus();
  }

  const modelList =
    chat.models.length > 0
      ? [{ value: '', displayName: 'default (settings)' }, ...chat.models]
      : MODEL_OPTIONS.map((o) => ({ value: o.value, displayName: o.label }));
  if (!modelList.some((m) => m.value === 'claude-opus-5-5')) {
    modelList.push({ value: 'claude-opus-5-5', displayName: 'opus 5.5' });
  }
  if (!modelList.some((m) => m.value === 'claude-fable-5-2')) {
    modelList.push({ value: 'claude-fable-5-2', displayName: 'fable 5.2' });
  }
  const modelKnown = modelList.some((m) => m.value === (chat.model ?? ''));
  const modelValue = modelKnown ? chat.model || DEFAULT_MODEL : CURRENT_MODEL;

  return (
    <div className="flex h-full">
      <div
        className="flex min-w-0 flex-1 flex-col"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files?.length) void uploadFiles(e.dataTransfer.files);
        }}
      >
        {/* §14c: under sm the row wraps — the path takes the first line, the controls
            the second, and that second line scrolls sideways instead of stacking
            three selects into three rows on a 375px screen. */}
        <div className="safe-x flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-1.5 text-xs text-muted-foreground sm:px-4">
          {/* C5: the path may not eat the row — clamped, full path on hover, click copies it */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={() => void copyField('cwd-header', chat.cwd)}
                aria-label="Working directory — click to copy"
                className="mono min-w-0 basis-full truncate text-left transition-colors duration-[var(--motion-fast)] ease-[var(--motion-ease)] hover:text-foreground sm:max-w-[30%] sm:basis-auto"
              >
                {chat.cwd.replace(/^\/home\/[^/]+/, '~')}
              </button>
            </TooltipTrigger>
            <TooltipContent>{copiedField === 'cwd-header' ? 'copied' : `${chat.cwd} · click to copy`}</TooltipContent>
          </Tooltip>
          {/* the strip: model · permissions · effort — one scroll container so nothing
              is ever clipped off the right edge of a phone */}
          <div className="-mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <Select
              value={modelValue}
              onValueChange={(v) => {
                if (v !== CURRENT_MODEL) setChatModel(chat.chatId, v === DEFAULT_MODEL ? '' : v);
              }}
            >
              {/* C2: short display name in the trigger; the full id lives in the title + session dropdown */}
              <SelectTrigger size="sm" className="max-w-44 shrink-0" title={chat.model ?? 'model from settings'}>
                <span className="truncate">{modelLabel(chat.model) ?? 'default'}</span>
              </SelectTrigger>
              <SelectContent>
                {!modelKnown && chat.model && <SelectItem value={CURRENT_MODEL}>{modelLabel(chat.model)}</SelectItem>}
                {modelList.map((m) => (
                  <SelectItem key={m.value || DEFAULT_MODEL} value={m.value || DEFAULT_MODEL}>
                    {m.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={chat.permMode} onValueChange={(v) => setPermMode(chat.chatId, v)}>
              {/* C4: a dangerous mode has to read as dangerous while the select is closed */}
              <SelectTrigger
                size="sm"
                className={cn(
                  'shrink-0',
                  chat.permMode === 'bypassPermissions' &&
                    'border-destructive/60 text-destructive hover:border-destructive hover:text-destructive',
                  chat.permMode === 'plan' && 'border-highlight/60 text-highlight hover:border-highlight hover:text-highlight',
                )}
                title="Permission mode"
              >
                <SelectValue placeholder="permissions" />
              </SelectTrigger>
              <SelectContent>
                {PERM_MODE_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.danger && <Warning className="text-destructive" />}
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* Effort: no SDK control channel exists for it, so the engine respawns the
                session with `resume`. The store's notice says which happened. */}
            <Select
              value={chat.effort || SETTINGS_EFFORT}
              onValueChange={(v) => setEffort(chat.chatId, v === SETTINGS_EFFORT ? '' : v)}
            >
              <SelectTrigger size="sm" className="shrink-0" title="Reasoning effort (restarts the session)">
                <span className="truncate">{chat.effort ? `effort: ${chat.effort}` : 'effort: settings'}</span>
              </SelectTrigger>
              <SelectContent>
                {EFFORT_OPTIONS.map((o) => (
                  <SelectItem key={o.value || SETTINGS_EFFORT} value={o.value || SETTINGS_EFFORT}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {/* the chat's own folder, one tap away: find a file, a shell there, its git changes,
              Claude's memory for it — four buttons with room to spare, one menu when the
              file panel or a narrow window leaves the selects no space */}
          {(() => {
            const folderActions = [
              ['Find a file in this folder', <MagnifyingGlass size={16} />, () => useStore.getState().openFileFinder(chat.cwd)],
              ['Terminal in this folder', <TerminalWindow size={16} />, () => useStore.getState().openTerminalAt(chat.cwd, 'shell')],
              ['Review changes in this folder', <GitDiff size={16} />, () => useStore.getState().openReview(chat.cwd)],
              ['Claude setup: memory, skills, agents, MCP', <Brain size={16} />, () => useStore.getState().openMemory(chat.cwd)],
              ...(useStore.getState().vscode.available
                ? ([['Open this folder in VS Code', <Code size={16} />, () => useStore.getState().openCode(chat.cwd)]] as const)
                : []),
            ] as const;
            return (
              <>
                <div className={cn('shrink-0 items-center', panelOpen ? 'hidden' : 'hidden xl:flex')}>
                  {folderActions.map(([label, icon, run]) => (
                    <Tooltip key={label}>
                      <TooltipTrigger asChild>
                        <Button variant="ghost" size="icon-sm" className="touch:size-9" aria-label={label} onClick={run}>
                          {icon}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{label}</TooltipContent>
                    </Tooltip>
                  ))}
                </div>
                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className={cn('touch:size-9 shrink-0', !panelOpen && 'xl:hidden')}
                          aria-label="This folder: find, terminal, review, memory"
                        >
                          <FolderOpen size={16} />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent>This folder: find, terminal, review, memory</TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent align="end">
                    {folderActions.map(([label, icon, run]) => (
                      <DropdownMenuItem key={label} onSelect={run} className="gap-2">
                        {icon}
                        {label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            );
          })()}
          {/* C1+C3: the session id and the running cost live behind this, on demand —
              neither earns permanent space in the chat chrome. */}
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" className="touch:size-9 shrink-0" aria-label="Session details">
                    <Info size={16} />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Session details</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuLabel>Session</DropdownMenuLabel>
              {chat.sessionId ? (
                <DropdownMenuItem
                  onSelect={(e) => {
                    e.preventDefault();
                    void copyField('session', chat.sessionId ?? '');
                  }}
                  className="gap-2"
                >
                  <span className="mono min-w-0 flex-1 truncate text-xs">{chat.sessionId}</span>
                  <Copy size={14} className="shrink-0 text-muted-foreground" />
                  <span className="sr-only">Copy session id</span>
                </DropdownMenuItem>
              ) : (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">not started yet</div>
              )}
              {copiedField === 'session' && <div className="px-2 pb-1 text-[11px] text-primary">copied</div>}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Model</DropdownMenuLabel>
              {/* C2: short name reads, full id stays available right under it */}
              <div className="space-y-0.5 px-2 pb-1.5">
                <div className="text-xs">{modelLabel(chat.model) ?? 'from settings'}</div>
                {chat.model && <div className="mono text-[11px] text-muted-foreground break-all">{chat.model}</div>}
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Effort</DropdownMenuLabel>
              <div className="px-2 pb-1.5 text-xs">{chat.effort || 'from settings.json'}</div>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Total cost</DropdownMenuLabel>
              <div className="px-2 pb-1.5 text-xs tabular-nums">${chat.costUsd.toFixed(4)}</div>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>MCP servers</DropdownMenuLabel>
              <McpStatus chat={chat} />
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Working directory</DropdownMenuLabel>
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  void copyField('cwd', chat.cwd);
                }}
                className="gap-2"
              >
                <span className="mono min-w-0 flex-1 truncate text-xs">{chat.cwd}</span>
                <Copy size={14} className="shrink-0 text-muted-foreground" />
                <span className="sr-only">Copy working directory</span>
              </DropdownMenuItem>
              {copiedField === 'cwd' && <div className="px-2 pb-1 text-[11px] text-primary">copied</div>}
              <DropdownMenuSeparator />
              {/* a plain download link: the server names the file and sends it as an attachment */}
              <DropdownMenuItem asChild className="gap-2">
                <a href={`/api/chats/${chat.chatId}/export`} download>
                  <DownloadSimple size={14} className="shrink-0 text-muted-foreground" />
                  <span className="text-xs">Export as Markdown</span>
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* the stage: transcript + composer, and the chat scene's layers beside them (ChatScene.tsx).
            Mermaid's zoom canvas is portaled to <body>, so nothing here can trap it. */}
        <div ref={setStageEl} className="chat-stage relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
          className="safe-x scroll-fade-y flex-1 overflow-y-auto px-3 py-3 sm:px-4"
        >
          <div className="mx-auto max-w-3xl">
            {chat.replaying && chat.items.length === 0 && <TranscriptSkeleton />}
            {/* A resumed chat with nothing stored and no transcript on disk used to
                render as a blank pane with no explanation at all. */}
            {!chat.replaying && chat.items.length === 0 && !chat.live && chat.sessionId && (
              <div className="py-6 text-center text-sm text-muted-foreground">
                No messages are stored for this session — its history lives in{' '}
                <span className="mono">~/.claude</span> and could not be loaded. The session itself still resumes:
                just send a message.
              </div>
            )}
            {!chat.replaying && chat.items.length === 0 && !chat.live && !chat.running && !chat.sessionId && (
              <EmptyState
                icon={scene === 'crew' && tier !== 'peek' ? undefined : <RoboCrew size={84} />}
                title="What shall we build?"
                className="py-14"
              >
                Type a message below. Pip, Bolt and Dot are listening.
              </EmptyState>
            )}
            {chat.items.map((it, index) => {
              const point = points.get(index);
              return (
                <div key={it.key} data-search-index={index} className={cn('group/turn', index === searchIndex && 'rounded-md ring-1 ring-highlight')}>
                  <Message item={it} />
                  {point && (
                    <BranchActions
                      chatId={chat.chatId}
                      point={point}
                      running={chat.running}
                      retry={point.kind === 'end' && point.last ? retryPrompt : null}
                    />
                  )}
                </div>
              );
            })}
            {chat.live && (
              <div className="opacity-95">
                <Markdown text={chat.live} />
                <span className="inline-block h-4 w-2 animate-pulse rounded-sm bg-primary align-text-bottom" />
              </div>
            )}
            {chat.perms.map((p) =>
              questionsOf(p) ? (
                <QuestionCard key={p.requestId} chatId={chat.chatId} perm={p} />
              ) : (
                <PermissionPrompt key={p.requestId} chatId={chat.chatId} perm={p} />
              ),
            )}
            {/* Said before the next message is typed, not after it: this chat will not resume its old session. */}
            {chat.historyOnly && !chat.running && !chat.replaying && chat.items.length > 0 && (
              <p className="my-3 border-t border-border pt-3 text-center text-xs text-muted-foreground">
                The Claude Code session behind this chat is no longer on disk. Your next message continues in a fresh
                session that is given this history as text — files and tool results from before are not carried over.
              </p>
            )}
            {/* §13: stall notices and reconnect errors are announced, not just drawn */}
            <div aria-live="polite" aria-atomic="false">
              {chat.notice && (
                <Alert className="my-2 border-highlight/40 bg-highlight/10 text-highlight">
                  <Warning />
                  <div className="text-sm">{chat.notice}</div>
                </Alert>
              )}
              {chat.error && (
                <Alert variant="destructive" className="my-2">
                  <Warning />
                  <div className="text-sm">{chat.error}</div>
                </Alert>
              )}
              {fallback.enabled && offerApi(chat) && (
                <div className="my-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card px-3 py-2.5">
                  <span className="min-w-0 flex-1 text-sm text-muted-foreground">
                    Claude Code can’t answer right now. Your Anthropic API key can — billed per token, no tools.
                  </span>
                  <Button size="sm" onClick={() => continueViaApi(chat.chatId)}>
                    Continue with API
                  </Button>
                </div>
              )}
            </div>
            {chat.running && !chat.live && (
              <div className="my-3 flex items-center gap-2" role="status">
                <Robo size={22} mood="thinking" />
                <span className="serif thinking-live text-sm text-muted-foreground italic">{chat.thinkingLive ? 'thinking…' : 'working…'}</span>
              </div>
            )}
          </div>
        </div>

        {/* safe-b keeps the send button above the iPhone home indicator */}
        <div className="safe-b safe-x shrink-0 px-3 pt-1 sm:px-4">
          <div className="mx-auto max-w-3xl">
            <TaskChecklist items={chat.items} running={chat.running} />
            <ChatStatusBar chat={chat} />
            {chat.viaApi && (
              <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <Badge variant="secondary" className="gap-1">
                  <Key />
                  API
                </Badge>
                <span>
                  Replies go through your Anthropic API key ({fallback.model || modelLabel(chat.model) || 'chat model'}): billed
                  per token, no tools.
                </span>
                <button
                  type="button"
                  onClick={() => setViaApi(chat.chatId, false)}
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                >
                  Back to Claude Code
                </button>
              </div>
            )}
            {(attachments.length > 0 || uploading) && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                {attachments.map((a) => (
                  <Badge key={a.path} variant="secondary" className="gap-1.5 py-1">
                    <Paperclip />
                    {a.name}
                    <span className="text-muted-foreground">({(a.size / 1024).toFixed(0)} KB)</span>
                    <button
                      onClick={() => setAttachments((l) => l.filter((x) => x.path !== a.path))}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`Remove ${a.name}`}
                    >
                      <X size={12} />
                    </button>
                  </Badge>
                ))}
                {uploading && (
                  <span className="flex items-center gap-1.5 py-1 text-xs text-muted-foreground">
                    <CircleNotch size={12} className="animate-spin" />
                    uploading…
                  </span>
                )}
              </div>
            )}
            <ScenePeek
              key={chat.chatId}
              chatId={chat.chatId}
              tier={tier}
              typing={draft.trim().length > 0}
              sendTick={sendTick}
            />
            <div className="relative">
              {cmdOpen && (
                // §13: a keyboard-driven list has to say so — listbox + options,
                // with the highlighted row marked selected.
                <div
                  role="listbox"
                  aria-label="Slash commands"
                  className="absolute bottom-full right-0 left-0 z-20 mx-auto mb-2 max-w-3xl overflow-hidden rounded-lg border border-border bg-card shadow-lg"
                >
                  {cmdMatches.map((c, i) => (
                    <div
                      key={c.name}
                      role="option"
                      aria-selected={i === cmdSelectedSafe}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickCommand(c.name);
                      }}
                      onMouseEnter={() => setCmdSelected(i)}
                      className={cn(
                        'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
                        i === cmdSelectedSafe && 'bg-accent',
                      )}
                    >
                      {/* CP4: the characters you already typed are the ones that matched — say so */}
                      <span className="mono shrink-0">
                        /<b className="font-semibold text-accent-foreground">{c.name.slice(0, cmdPrefix.length)}</b>
                        {c.name.slice(cmdPrefix.length)}
                      </span>
                      {c.argumentHint && <span className="shrink-0 text-muted-foreground">{c.argumentHint}</span>}
                      <span className="truncate text-muted-foreground">{c.description}</span>
                    </div>
                  ))}
                  {/* CP4: the keys that drive this list, where a footer belongs. Tab and Enter
                      both *complete* here (a second Enter sends) — the hint says what happens. */}
                  <div className="border-t border-border px-3 py-1 text-right text-[11px] text-muted-foreground">
                    ↹ or ↵ complete · esc dismiss
                  </div>
                </div>
              )}
              {/* One floating card: the text on top, its controls beneath (index.css "Composer") */}
              <div className="composer rounded-2xl border border-input bg-card/90 shadow-lg backdrop-blur-md">
                <Textarea
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={(e) => {
                    if (e.clipboardData.files?.length) {
                      e.preventDefault();
                      void uploadFiles(e.clipboardData.files);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (cmdOpen) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setCmdSelected((i) => (i + 1) % cmdMatches.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setCmdSelected((i) => (i - 1 + cmdMatches.length) % cmdMatches.length);
                        return;
                      }
                      if (e.key === 'Tab' || e.key === 'Enter') {
                        e.preventDefault();
                        pickCommand(cmdMatches[cmdSelectedSafe].name);
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setCmdDismissed(true);
                        return;
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  rows={Math.min(8, Math.max(1, draft.split('\n').length))}
                  placeholder="Message Claude…"
                  // CP5: eight rows then scroll — stated outright rather than left to the UA default
                  className="max-h-52 min-h-11 resize-none overflow-y-auto rounded-none border-0 bg-transparent px-4 pt-3 pb-1 text-[14.5px] shadow-none focus-visible:border-0"
                />
                <div className="flex items-center gap-1.5 px-2 pb-2">
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void uploadFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  {/* CP1: tooltip pairs with the aria-label, and the clip flashes once on a
                      successful upload so the silent success is actually visible. */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => fileRef.current?.click()}
                        aria-label="Attach files"
                        className="size-9 rounded-xl"
                      >
                        <Paperclip
                          key={uploadFlash}
                          size={16}
                          className={cn(uploadFlash > 0 && 'flash-highlight')}
                        />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Attach files — or paste / drop anywhere</TooltipContent>
                  </Tooltip>
                  {/* CP3: learnable once, then out of the way */}
                  {sendCount < HINTS_AFTER && (
                    <span className="hidden min-w-0 flex-1 truncate text-[11px] text-muted-foreground sm:block">
                      Enter to send · Shift+Enter newline · paste or drop files
                    </span>
                  )}
                  <div className="ml-auto flex shrink-0 items-center gap-1.5">
                    {chat.running && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="destructive"
                            onClick={() => interrupt(chat.chatId)}
                            aria-label="Interrupt current turn"
                            className="h-9 rounded-xl font-semibold"
                          >
                            <Stop size={16} weight="fill" />
                            {/* §14c: at 375px the label is the first thing that has to go */}
                            <span className="hidden sm:inline">Stop</span>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Interrupt current turn (queued messages survive)</TooltipContent>
                      </Tooltip>
                    )}
                    {chat.running && !chat.viaApi && (draft.trim() || attachments.length > 0) && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="secondary"
                            onClick={stopAndSend}
                            disabled={uploading}
                            aria-label="Stop and send this message now"
                            className="h-9 rounded-xl font-semibold"
                          >
                            <Lightning size={16} weight="fill" />
                            <span className="hidden sm:inline">Stop &amp; send</span>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Stop the current answer and send this message right away</TooltipContent>
                      </Tooltip>
                    )}
                    <Button
                      onClick={submit}
                      disabled={(!draft.trim() && attachments.length === 0) || uploading}
                      title={chat.running ? 'Queues while Claude is working' : 'Send'}
                      aria-label={chat.running ? 'Queue message' : 'Send message'}
                      className="h-9 rounded-xl font-semibold shadow-glow disabled:shadow-none"
                    >
                      {uploading ? <CircleNotch size={16} className="animate-spin" /> : <PaperPlaneRight size={16} weight="fill" />}
                      <span className="hidden sm:inline">{chat.running ? 'Queue' : 'Send'}</span>
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <ChatScene
          key={chat.chatId}
          chatId={chat.chatId}
          tier={tier}
          typing={draft.trim().length > 0}
          sendTick={sendTick}
        />
        </div>
      </div>
      {panelOpen && <FilePanel />}
    </div>
  );
}
