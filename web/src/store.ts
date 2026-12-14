import { create } from 'zustand';
import { api, apiError } from './api';
import type {
  Todo, CalEvent, BriefingState, Repeat, CalendarFeed, BriefingPrefs, BriefingNote,
  NewsArchiveEntry, NewsDay, NewsPrefs, NewsStatus, SavedNewsItem,
} from './types';
import { wsc } from './ws';
import { chatLabel } from './lib/labels';
import { isPrivateCwd, readWorkMode, storeWorkMode } from './lib/privacy';
import { notifyIfHidden } from './lib/notify';

const WORKSPACE_KEY = 'cc.workspace';
function readActiveWorkspace(): string | null {
  try {
    return localStorage.getItem(WORKSPACE_KEY) || null;
  } catch {
    return null;
  }
}
function storeActiveWorkspace(id: string | null): void {
  try {
    if (id) localStorage.setItem(WORKSPACE_KEY, id);
    else localStorage.removeItem(WORKSPACE_KEY);
  } catch {}
}

/** Steps kept per subagent for the running-agents dock. */
const AGENT_FEED_MAX = 40;

/** A subagent's assistant content → dock steps: each tool call as one line, text trimmed. */
function agentSteps(content: unknown): AgentStep[] {
  if (!Array.isArray(content)) return [];
  const out: AgentStep[] = [];
  for (const b of content as any[]) {
    if (b?.type === 'tool_use' && typeof b.name === 'string') {
      const inp = b.input ?? {};
      const hint = [inp.command, inp.file_path, inp.pattern, inp.url, inp.query, inp.description, inp.prompt].find(
        (v) => typeof v === 'string' && v.trim(),
      ) as string | undefined;
      out.push({ kind: 'tool', name: b.name.replace(/^mcp__/, ''), text: (hint ?? '').replace(/\s+/g, ' ').slice(0, 200) });
    } else if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      out.push({ kind: 'text', text: b.text.trim().replace(/\s+/g, ' ').slice(0, 300) });
    }
  }
  return out;
}

/** The server's live task list (`sync.state`) → client rows, keeping what this tab already knew. */
function adoptServerTasks(known: BgTask[] | undefined, server: any[]): BgTask[] {
  const byId = new Map((known ?? []).map((t) => [t.taskId, t]));
  return server
    .filter((t) => typeof t?.taskId === 'string')
    .map((t) => {
      const prev = byId.get(t.taskId);
      return {
        ...prev,
        taskId: t.taskId,
        type: t.type ?? prev?.type ?? 'task',
        subagentType: t.subagentType ?? prev?.subagentType,
        description: t.description ?? prev?.description ?? '',
        toolUseId: t.toolUseId ?? prev?.toolUseId,
        background: !!t.background,
        prompt: t.prompt ?? prev?.prompt,
        activity: prev?.activity ?? t.activity ?? (t.lastTool ? `using ${t.lastTool}` : undefined),
        toolUses: prev?.toolUses ?? t.toolUses,
        // the server's clock started it; this tab's first sight is no better
        seenAt: prev?.seenAt ?? (typeof t.startedAt === 'number' ? t.startedAt : Date.now()),
      };
    });
}
import type {
  AgentStep,
  BgTask,
  ChatDefaults,
  ChatItem,
  ChatState,
  FileView,
  OpenFile,
  PermRequest,
  ProjectInfo,
  RewindResult,
  SessionSummary,
  StoredChat,
  Workspace,
} from './types';

export type SetupTab = 'memory' | 'skills' | 'agents' | 'commands' | 'mcp' | 'loaded';

export type View = 'chat' | 'today' | 'news' | 'briefing' | 'terminal' | 'config' | 'browser' | 'settings' | 'review' | 'code';


/** The five levels `claude --effort` accepts, plus "leave it to settings.json". */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

interface Store {
  authed: boolean | null;
  wsUp: boolean;
  view: View;
  // planner
  todos: Todo[];
  calEvents: CalEvent[];
  briefing: BriefingState | null;
  briefingOpen: boolean;
  /** true from the moment a fresh day's briefing lands until it has been opened */
  briefingUnread: boolean;
  /** last planner mutation failure, surfaced in the Today view */
  plannerError: string | null;
  toasts: { id: number; kind: 'done' | 'error'; text: string }[];
  calendarFeeds: CalendarFeed[];
  syncingCalendars: boolean;
  briefingPrefs: BriefingPrefs | null;
  calendarRefreshMinutes: number;
  /** the dialog opened itself (first open of the day) rather than being asked for */
  briefingAutoOpened: boolean;
  // the news archive
  /** Days (the archive, one day at a time) or Saved (the reading list) */
  newsMode: 'days' | 'saved';
  /** the day the News view is showing */
  newsDate: string;
  newsDay: NewsDay | null;
  newsSaved: SavedNewsItem[];
  newsSavedLoaded: boolean;
  newsArchive: NewsArchiveEntry[];
  newsStatus: NewsStatus | null;
  newsPrefs: NewsPrefs | null;
  /** a GET for the day is in flight — drives the skeleton, not the "collecting" banner */
  newsLoading: boolean;
  /** §14b: the sidebar is a drawer below md — the header's menu button drives this */
  navOpen: boolean;
  projects: ProjectInfo[];
  sessions: Record<string, SessionSummary[]>;
  chats: Record<string, ChatState>;
  recentChats: StoredChat[];
  /** how many stored chats the sidebar has asked for; grows with "Show more" */
  chatLimit: number;
  /** the server holds more chats than `recentChats` */
  moreChats: boolean;
  archivedChats: StoredChat[];
  activeChatId: string | null;
  novncUrl: string | null;
  desktopUrl: string | null;
  /** $HOME on the server — used to expand a leading `~` before hitting /api/file */
  home: string;
  /** every root the file API will serve ($HOME, /tmp, …) — shown in the dir browser */
  fileRoots: string[];
  /** work mode: chats in `privateFolders` are hidden from lists and search (per device) */
  workMode: boolean;
  /** the server's `[privacy] private_folders` */
  privateFolders: string[];
  setWorkMode(on: boolean): void;
  /** pinned work folders (server-side list) and this device's choice among them */
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  loadWorkspaces(): Promise<void>;
  /** replace the whole list; false (toasted) when the server refused it */
  saveWorkspaces(list: Workspace[]): Promise<boolean>;
  setActiveWorkspace(id: string | null): void;
  /** a request for the Terminal view to open a tab (consumed there) */
  terminalRequest: { mode: 'shell' | 'claude'; cwd: string; label: string; nonce: number } | null;
  openTerminalAt(cwd: string, mode?: 'shell' | 'claude', label?: string): void;
  consumeTerminalRequest(): void;
  /** the Code tab (VS Code serve-web behind the console): whether this server has it */
  vscode: { enabled: boolean; available: boolean };
  /** the folder the Code tab has open (null = the active workspace's) */
  codeFolder: string | null;
  openCode(folder?: string | null): void;
  /** Open a file in VS Code (at a line), starting VS Code / opening the Code tab as needed. */
  openInVSCode(path: string, line?: number): Promise<void>;
  /** the folder the Review (git changes) view shows */
  reviewRoot: string | null;
  openReview(root: string): void;
  /** the folder the Find-a-file dialog searches; null = closed */
  fileFinderRoot: string | null;
  /** what the dialog opens with typed in, and the line a pick should open at */
  fileFinderQuery: string;
  fileFinderLine: number | null;
  openFileFinder(root: string | null, query?: string, line?: number): void;
  /** the folder whose Claude memory the Memory dialog edits; null = closed */
  memoryDir: string | null;
  /** which tab of the "Claude setup" dialog (memory, skills, agents, commands, MCP, loaded) */
  setupTab: SetupTab;
  openMemory(dir: string | null, tab?: SetupTab): void;
  /** what a new chat starts with; comes from config.ini via /api/status */
  chatDefaults: ChatDefaults;
  /** the API fallback, from /api/status: offered only when a key and the worker exist */
  fallback: { enabled: boolean; model: string };
  configVersion: number;
  /** true once the first /api/projects call has settled — drives sidebar skeletons */
  loadedProjects: boolean;
  /** true once the first /api/chats call has settled — drives sidebar skeletons */
  loadedRecentChats: boolean;

  /* ---- file preview panel ---- */
  panelOpen: boolean;
  openFiles: OpenFile[];
  activeFilePath: string | null;

  init(): Promise<void>;
  setAuthed(v: boolean): void;
  setView(v: View): void;
  loadPlanner(kind?: 'todos' | 'events'): Promise<void>;
  mutate(run: () => Promise<unknown>, optimistic?: () => void): Promise<void>;
  addTodo(text: string, due?: string | null, priority?: number, repeat?: Repeat, source?: 'user' | 'briefing'): Promise<void>;
  setTodoDone(id: number, done: boolean): Promise<void>;
  removeTodo(id: number): Promise<void>;
  addEvent(e: { title: string; start: string; end?: string | null; allDay?: boolean }): Promise<void>;
  removeEvent(id: number): Promise<void>;
  loadBriefing(opts?: { autoOpen?: boolean }): Promise<void>;
  regenerateBriefing(): Promise<void>;
  setBriefingOpen(open: boolean): void;
  clearPlannerError(): void;
  toast(text: string, kind?: 'done' | 'error'): void;
  dismissToast(id: number): void;
  loadCalendarFeeds(): Promise<void>;
  refreshCalendars(): Promise<void>;
  addCalendarFeed(url: string): Promise<void>;
  removeCalendarFeed(id: string): Promise<void>;
  loadBriefingPrefs(): Promise<void>;
  saveBriefingPrefs(patch: Partial<BriefingPrefs>): Promise<void>;
  saveCalendarSettings(patch: { refreshMinutes?: number; pastDays?: number; futureDays?: number }): Promise<void>;
  markBriefingRead(item: string, read: boolean): Promise<void>;
  saveReflection(answer: string): Promise<void>;
  reactToItem(item: string, title: string, reaction: 1 | -1 | 0): Promise<void>;
  breakdownTodo(id: number): Promise<void>;
  discussBriefingItem(item: string, prompt: string): void;
  startChat(prompt: string): void;
  markBriefingSeen(): void;
  setQuest(patch: { accepted?: boolean; done?: boolean }): Promise<void>;
  swapQuest(title?: string): Promise<void>;
  addBriefingNote(text: string): Promise<void>;
  removeBriefingNote(id: number): Promise<void>;
  // news
  openNews(date?: string): void;
  openSavedNews(): void;
  loadNewsDay(date: string): Promise<void>;
  loadSavedNews(): Promise<void>;
  saveNewsItem(item: { date: string; title: string; url?: string | null; source?: string | null; half: 'tech' | 'world'; why?: string | null; summary?: string | null; icon?: string | null }): Promise<void>;
  unsaveNewsItem(id: number): Promise<void>;
  loadNewsArchive(): Promise<void>;
  loadNewsStatus(): Promise<void>;
  collectNews(opts?: { date?: string; force?: boolean }): Promise<void>;
  loadNewsPrefs(): Promise<void>;
  saveNewsPrefs(patch: Partial<NewsPrefs>): Promise<void>;
  markNewsRead(item: string, read: boolean, date?: string): Promise<void>;
  discussNewsItem(item: string, prompt: string, date?: string): void;
  setNavOpen(open: boolean): void;
  loadProjects(): Promise<void>;
  loadSessions(projectId: string): Promise<void>;
  loadRecentChats(): Promise<void>;
  /** Fetch another page of stored chats. */
  loadMoreChats(): Promise<void>;
  setArchived(chatId: string, archived: boolean): Promise<void>;
  /** Open a console chat by id, wherever it is — an older page, or the archive. False when it no longer exists. */
  openChatById(chatId: string): Promise<boolean>;
  newChat(cwd: string, opts?: { model?: string; permissionMode?: string; effort?: string }): string;
  resumeChat(project: ProjectInfo, session: SessionSummary, fork?: boolean): Promise<string>;
  openStoredChat(row: StoredChat): Promise<void>;
  setChatSearchTarget(chatId: string, text: string): void;
  /**
   * Branch a chat into a NEW one holding its history up to the end of the turn with
   * assistant message `afterMessageId` (null = before the first message). `retry`
   * resends `resend` there (regenerate); `edit` opens with `prefill` in the composer.
   * Resolves to the branch's chat id, or null when it could not be made (toasted).
   */
  forkChat(
    chatId: string,
    afterMessageId: string | null,
    opts: { kind: 'branch' | 'edit' | 'retry'; resend?: string; prefill?: string },
  ): Promise<string | null>;
  clearPrefill(chatId: string): void;
  /** Restore the files Claude changed since user message `uuid` (dryRun: only report what would change). */
  rewindFiles(chatId: string, uuid: string, dryRun: boolean): Promise<RewindResult>;
  /** false = not sent (the composer keeps its draft) */
  sendMessage(chatId: string, text: string): boolean;
  /** Answer this chat's last message through the API fallback and stay in API mode. */
  continueViaApi(chatId: string): void;
  setViaApi(chatId: string, on: boolean): void;
  setChatModel(chatId: string, model: string): void;
  setPermMode(chatId: string, mode: string): void;
  setEffort(chatId: string, effort: string): void;
  renameChat(chatId: string, title: string): Promise<void>;
  togglePin(chatId: string, pinned: boolean): Promise<void>;
  interrupt(chatId: string): void;
  answerPermission(
    chatId: string,
    requestId: string,
    allow: boolean,
    always?: boolean,
    /** AskUserQuestion only: question text → chosen label(s). */
    answers?: Record<string, string>,
    /** a deny's words to Claude (plan review: "keep planning — …") */
    message?: string,
  ): void;
  closeChat(chatId: string): void;
  deleteChat(chatId: string): Promise<void>;
  setActiveChat(id: string | null): void;

  setPanelOpen(open: boolean): void;
  setActiveFile(path: string): void;
  /** `line`: open scrolled to (and marking) that 1-based line */
  openFile(path: string, opts?: { replace?: string; line?: number }): Promise<void>;
  closeFile(path: string): void;
  setFileDraft(path: string, draft: string): void;
  /** `force`: write even though the file changed on disk since it was loaded */
  saveFile(path: string, opts?: { force?: boolean }): Promise<void>;
  /** `discard`: drop unsaved edits and show what is on disk now */
  refreshFile(path: string, opts?: { discard?: boolean }): Promise<void>;
}

let chatCounter = 0;
/** path → when we last saved it: our own write's file.changed must not mark the tab stale */
const recentSaves = new Map<string, number>();
/** chat.rewind_files requests waiting for their chat.rewind_result */
const rewindWaiters = new Map<string, (r: RewindResult) => void>();
let toastSeq = 0;

/** Path-based routing: keep the URL in sync so refresh restores the same page. */
function syncUrl(view: View, chatId?: string | null, newsPath?: string): void {
  const path =
    view === 'chat' && chatId ? `/chat/${chatId}`
    : view === 'news' && newsPath ? `/news/${newsPath}`
    : `/${view}`;
  if (location.pathname !== path) history.replaceState(null, '', path);
}

/** The chip under an API-fallback answer: which model, what it cost, what was left out. */
function fallbackNote(e: any): string {
  const f = e.fallback ?? {};
  const u = e.usage ?? {};
  const cost = f.costKnown ? `$${Number(e.total_cost_usd ?? 0).toFixed(4)}` : 'cost unknown for this model';
  const lines = [
    `Answered through the Anthropic API with ${f.model ?? 'an unknown model'}: no tools, billed per token.`,
    `${u.input ?? 0} input + ${u.cache_read ?? 0} cached + ${u.cache_write ?? 0} cache-write tokens in, ${u.output ?? 0} out · ${cost}`,
  ];
  if (f.dropped) lines.push(`The oldest ${f.dropped} messages were left out to fit the history budget.`);
  if (f.finish === 'length') lines.push('The answer reached max_tokens and is cut off.');
  return `<api-fallback>\n${lines.join('\n')}\n</api-fallback>`;
}

/** Local YYYY-MM-DD — the News view's notion of "today" until the server says otherwise. */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function emptyChat(chatId: string, cwd: string, title: string): ChatState {
  return {
    chatId,
    sessionId: null,
    cwd,
    title,
    titleLocked: false,
    items: [],
    live: '',
    running: false,
    thinkingLive: false,
    perms: [],
    costUsd: 0,
    model: null,
    error: null,
    notice: null,
    lastSeq: 0,
    blockSeen: {},
    permMode: 'default',
    effort: '',
    commands: [],
    models: [],
  };
}

export const useStore = create<Store>((set, get) => {
  /**
   * Replay batching. A stored chat can hold well over a thousand events, and every
   * one of them used to be its own `set()` — a thousand store commits, a thousand
   * React renders, for one transcript that appears all at once anyway. While a batch
   * is open the mutations accumulate here and land as a single commit.
   */
  let batch: Record<string, ChatState> | null = null;

  function updChat(chatId: string, fn: (c: ChatState) => Partial<ChatState>): void {
    if (batch) {
      const c = batch[chatId] ?? get().chats[chatId];
      if (!c) return;
      batch[chatId] = { ...c, ...fn(c) };
      return;
    }
    set((s) => {
      const c = s.chats[chatId];
      if (!c) return s;
      return { chats: { ...s.chats, [chatId]: { ...c, ...fn(c) } } };
    });
  }

  /** Run `body` with updChat batched, then commit whatever it touched in one go. */
  function batched(body: () => void): void {
    const outer = batch;
    if (!outer) batch = {};
    try {
      body();
    } finally {
      if (!outer) {
        const staged = batch;
        batch = null;
        if (staged && Object.keys(staged).length > 0) {
          set((s) => {
            const chats = { ...s.chats };
            for (const [id, c] of Object.entries(staged)) if (chats[id]) chats[id] = c;
            return { chats };
          });
        }
      }
    }
  }

  function updFile(path: string, fn: (f: OpenFile) => Partial<OpenFile>): void {
    set((s) => {
      if (!s.openFiles.some((f) => f.path === path)) return s;
      return { openFiles: s.openFiles.map((f) => (f.path === path ? { ...f, ...fn(f) } : f)) };
    });
  }

  /**
   * CP2: the queue drains when the turn moves on — every `user` event from the SDK
   * and every turn `result` means nothing is waiting behind the current one any more.
   */
  function unqueue(c: ChatState): Partial<ChatState> {
    if (!c.items.some((it) => it.kind === 'user' && it.queued)) return {};
    return { items: c.items.map((it) => (it.kind === 'user' && it.queued ? { ...it, queued: false } : it)) };
  }

  /** `system/*` messages from the SDK: background tasks, compaction, retries. Everything else is ignored. */
  function handleSystem(chatId: string, e: any): void {
    // Task rows describe a process that may be long gone when they are replayed — only
    // live ones count. After a replay, `sync.state` brings the server's own live list.
    const replaying = !!get().chats[chatId]?.replaying;
    switch (e.subtype) {
      case 'background_tasks_changed':
        // REPLACE semantics for the background set; foreground subagents are not in it
        if (replaying) return;
        updChat(chatId, (c) => {
          const known = new Map((c.bgTasks ?? []).map((t) => [t.taskId, t]));
          const tasks: any[] = (Array.isArray(e.tasks) ? e.tasks : []).filter((t: any) => !t.ambient);
          const ids = new Set(tasks.map((t) => t.task_id));
          return {
            bgTasks: [
              ...(c.bgTasks ?? []).filter((t) => t.background === false && !ids.has(t.taskId)),
              ...tasks.map((t) => ({
                ...known.get(t.task_id),
                taskId: t.task_id,
                type: t.task_type ?? 'task',
                subagentType: t.subagent_type ?? known.get(t.task_id)?.subagentType,
                description: t.description ?? '',
                background: true,
                seenAt: known.get(t.task_id)?.seenAt ?? Date.now(),
              })),
            ],
          };
        });
        return;
      case 'task_started':
        if (replaying || e.ambient || e.skip_transcript || typeof e.task_id !== 'string') return;
        updChat(chatId, (c) => {
          const prev = (c.bgTasks ?? []).find((t) => t.taskId === e.task_id);
          const task: BgTask = {
            ...prev,
            taskId: e.task_id,
            type: e.task_type ?? prev?.type ?? 'task',
            subagentType: e.subagent_type ?? prev?.subagentType,
            description: e.description ?? prev?.description ?? '',
            toolUseId: e.tool_use_id ?? prev?.toolUseId,
            background: e.is_backgrounded ?? prev?.background ?? false,
            prompt: typeof e.prompt === 'string' ? e.prompt : prev?.prompt,
            seenAt: prev?.seenAt ?? Date.now(),
          };
          return { bgTasks: [...(c.bgTasks ?? []).filter((t) => t.taskId !== e.task_id), task] };
        });
        return;
      case 'task_updated': {
        if (replaying) return;
        const patch = e.patch ?? {};
        updChat(chatId, (c) => ({
          bgTasks: ['completed', 'failed', 'killed', 'stopped'].includes(patch.status)
            ? (c.bgTasks ?? []).filter((t) => t.taskId !== e.task_id)
            : (c.bgTasks ?? []).map((t) =>
                t.taskId === e.task_id
                  ? {
                      ...t,
                      ...(typeof patch.is_backgrounded === 'boolean' ? { background: patch.is_backgrounded } : {}),
                      ...(typeof patch.description === 'string' ? { description: patch.description } : {}),
                    }
                  : t,
              ),
        }));
        return;
      }
      case 'task_notification':
        if (replaying) return;
        updChat(chatId, (c) => ({ bgTasks: (c.bgTasks ?? []).filter((t) => t.taskId !== e.task_id) }));
        return;
      case 'task_progress':
        if (replaying) return;
        updChat(chatId, (c) => {
          const tasks = c.bgTasks ?? [];
          const activity = e.summary || (e.last_tool_name ? `using ${e.last_tool_name}` : undefined);
          // progress for a task we never saw start (this tab connected mid-run) adds it
          if (!tasks.some((t) => t.taskId === e.task_id)) {
            if (typeof e.task_id !== 'string') return {};
            return {
              bgTasks: [
                ...tasks,
                {
                  taskId: e.task_id,
                  type: e.subagent_type ? 'local_agent' : 'task',
                  subagentType: e.subagent_type,
                  description: e.description ?? '',
                  toolUseId: e.tool_use_id,
                  activity,
                  toolUses: e.usage?.tool_uses,
                  seenAt: Date.now() - (e.usage?.duration_ms ?? 0),
                },
              ],
            };
          }
          return {
            bgTasks: tasks.map((t) =>
              t.taskId === e.task_id ? { ...t, activity: activity ?? t.activity, toolUses: e.usage?.tool_uses ?? t.toolUses } : t,
            ),
          };
        });
        return;
      case 'compact_boundary': {
        const m = e.compact_metadata ?? {};
        const k = (n: number) => `${Math.round(n / 1000)}k`;
        const text = `Context ${m.trigger === 'manual' ? 'compacted' : 'auto-compacted'}${m.pre_tokens ? `: ${k(m.pre_tokens)}${m.post_tokens ? ` → ${k(m.post_tokens)}` : ''} tokens` : ''} — earlier turns are now a summary.`;
        updChat(chatId, (c) => ({ items: [...c.items, { kind: 'info', key: `cb${e.uuid ?? c.items.length}`, text }], notice: null }));
        return;
      }
      case 'status':
        // only ever clear our own "compacting" notice — not a stall or limit message
        updChat(chatId, (c) => ({
          notice: e.status === 'compacting' ? 'Compacting the conversation…' : c.notice === 'Compacting the conversation…' ? null : c.notice,
        }));
        return;
      case 'api_retry':
        updChat(chatId, () => ({
          notice: `The API is busy — retrying${e.attempt ? ` (attempt ${e.attempt}${e.max_retries ? ` of ${e.max_retries}` : ''})` : ''}…`,
        }));
        return;
    }
  }

  /** SDK message → chat items. Top-level only; subagent traffic rolls up onto its tool card. */
  function handleEvent(chatId: string, e: any): void {
    const parentTool: string | null = e?.parent_tool_use_id ?? null;

    if (e.type === 'stream_event') {
      if (parentTool) return; // subagent deltas must never touch the top-level live buffer
      const ev = e.event;
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
        updChat(chatId, (c) => ({ live: c.live + ev.delta.text, thinkingLive: false, notice: null }));
      } else if (ev?.type === 'content_block_start') {
        updChat(chatId, () => ({ thinkingLive: ev.content_block?.type === 'thinking' }));
      }
      return;
    }

    if (e.type === 'system') {
      handleSystem(chatId, e);
      return;
    }
    if (e.type === 'rate_limit_event') {
      const info = e.rate_limit_info ?? {};
      updChat(chatId, () => ({
        rateLimit: { status: info.status, resetsAt: info.resetsAt, type: info.rateLimitType, utilization: info.utilization },
        ...(info.status === 'rejected' && !get().chats[chatId]?.replaying
          ? { notice: `Usage limit reached${info.resetsAt ? ` — resets at ${new Date(info.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}.` }
          : {}),
      }));
      return;
    }

    if (e.type === 'assistant' || e.type === 'user') {
      if (parentTool) {
        // nested subagent event → bump the counter on its Agent tool card, and keep its
        // last steps for the running-agents dock (history too: a replay rebuilds them)
        const steps = e.type === 'assistant' ? agentSteps(e.message?.content) : [];
        updChat(chatId, (c) => ({
          items: c.items.map((it) =>
            it.kind === 'tool_use' && it.toolUseId === parentTool ? { ...it, subCount: (it.subCount ?? 0) + 1 } : it,
          ),
          ...(steps.length
            ? { agentFeed: { ...c.agentFeed, [parentTool]: [...(c.agentFeed?.[parentTool] ?? []), ...steps].slice(-AGENT_FEED_MAX) } }
            : {}),
        }));
        return;
      }
    }

    if (e.type === 'assistant') {
      const msgId = e.message?.id ?? Math.random().toString(36);
      updChat(chatId, (c) => {
        const start = c.blockSeen[msgId] ?? 0;
        const items: ChatItem[] = [];
        const content = e.message?.content ?? [];
        for (let i = 0; i < content.length; i++) {
          const b = content[i];
          const key = `${msgId}:${start + i}`;
          if (b.type === 'text' && b.text)
            items.push({ kind: 'text', key, text: b.text, ...(e.message?.model === '<synthetic>' ? { synthetic: true } : {}) });
          else if (b.type === 'thinking' && b.thinking) items.push({ kind: 'thinking', key, text: b.thinking });
          else if (b.type === 'tool_use') {
            if (!c.items.some((it) => it.kind === 'tool_use' && it.toolUseId === b.id))
              items.push({ kind: 'tool_use', key, toolUseId: b.id, name: b.name, input: b.input, done: false });
          }
        }
        // an API-fallback answer's model is the fallback's, not this chat's Claude Code model
        const realModel =
          e.message?.model && e.message.model !== '<synthetic>' && !String(msgId).startsWith('fallback-') ? e.message.model : null;
        return {
          live: '',
          thinkingLive: false,
          notice: null,
          model: realModel ?? c.model,
          blockSeen: { ...c.blockSeen, [msgId]: start + content.length },
          items: [...c.items, ...items],
        };
      });
      return;
    }

    if (e.type === 'user') {
      updChat(chatId, unqueue);
      const content = e.message?.content;
      // local command output (/cost, /context, …) arrives as a plain string
      if (typeof content === 'string') {
        const out = content.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/)?.[1]?.trim();
        if (out) {
          updChat(chatId, (c) => ({
            items: [...c.items, { kind: 'text', key: `lc${c.items.length}-${out.length}`, text: '```\n' + out + '\n```' }],
          }));
        } else if (/^\s*</.test(content)) {
          updChat(chatId, (c) => ({
            items: [...c.items, { kind: 'harness', key: `h${c.items.length}-${content.length}`, text: content }],
          }));
        }
        return;
      }
      if (!Array.isArray(content)) return;
      for (const b of content) {
        if (b.type === 'tool_result') {
          updChat(chatId, (c) => ({
            items: c.items.map((it) =>
              it.kind === 'tool_use' && it.toolUseId === b.tool_use_id
                ? { ...it, done: true, isError: !!b.is_error, result: renderToolResult(b.content) }
                : it,
            ),
          }));
        } else if (b.type === 'text' && b.text && /^\s*</.test(b.text)) {
          // harness-injected notifications (task results etc.) — compact system chip
          updChat(chatId, (c) => ({
            items: [...c.items, { kind: 'harness', key: `h${c.items.length}-${b.text.length}`, text: b.text }],
          }));
        }
        // plain user text is skipped: our own sends are added optimistically / via user_message replay
      }
      return;
    }

    if (e.type === 'result') {
      // the interrupted Claude Code turn's own result can land after the fallback started
      if (!e.fallback && get().chats[chatId]?.apiRunning) {
        updChat(chatId, (c) => ({ costUsd: c.costUsd + (e.cost_delta_usd ?? e.total_cost_usd ?? 0) }));
        return;
      }
      updChat(chatId, (c) => {
        // a message queued behind this turn (Stop & send) is answered next: still working
        const queuedNext = c.items.some((it) => it.kind === 'user' && it.queued);
        return {
        ...unqueue(c),
        apiRunning: false,
        running: queuedNext,
        live: '',
        thinkingLive: false,
        perms: [],
        notice: !queuedNext && e.subtype && e.subtype !== 'success' ? `turn ended: ${e.subtype}` : null,
        // the turn's own share — total_cost_usd is a running total (older rows: no delta).
        // Not while replaying: a reopened chat starts from the stored total, which already
        // holds every one of these.
        costUsd: c.replaying ? c.costUsd : c.costUsd + (e.cost_delta_usd ?? e.total_cost_usd ?? 0),
        };
      });
      // an API-fallback answer says so, and what it cost — it was billed, not free
      if (e.fallback) updChat(chatId, (c) => ({ items: [...c.items, { kind: 'harness', key: `fb${c.items.length}`, text: fallbackNote(e) }] }));
      return;
    }
  }

  /** Erase every client-side trace of a chat — the open pane, the sidebar row, and the
   *  URL if we were sitting on it. Used by our own delete AND by the `chat.deleted`
   *  broadcast, so a second tab never keeps a pane pointing at rows that are gone. */
  /** The chat to show after `gone` closes: one the sidebar would list (work mode and the
   *  workspace hide the others — they must never pop onto the screen this way). */
  function nextVisibleChat(chats: Record<string, ChatState>): string | null {
    const s = get();
    const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? null;
    return (
      Object.values(chats).find(
        (c) =>
          !(s.workMode && isPrivateCwd(c.cwd, s.privateFolders)) &&
          (!ws || c.cwd === ws.path || c.cwd.startsWith(ws.path + '/')),
      )?.chatId ?? null
    );
  }

  function forgetChat(chatId: string): void {
    const s = get();
    const chats = { ...s.chats };
    delete chats[chatId];
    const activeChatId = s.activeChatId === chatId ? nextVisibleChat(chats) : s.activeChatId;
    set({ chats, activeChatId, recentChats: s.recentChats.filter((r) => r.chat_id !== chatId) });
    if (activeChatId !== s.activeChatId && s.view === 'chat') syncUrl('chat', activeChatId);
  }

  /**
   * Where a VS Code selection goes: the active chat if it works in that file's folder,
   * else an open or recent chat that does, else a new chat in the file's workspace (or
   * its own folder). It lands quoted in the composer, never sent on its own.
   */
  async function deliverSelection(m: { path: string; startLine: number; endLine: number; text: string; language?: string }) {
    const s = get();
    const inside = (cwd: string) => m.path.startsWith(cwd.replace(/\/+$/, '') + '/');
    let chatId: string | null = s.activeChatId && s.chats[s.activeChatId] && inside(s.chats[s.activeChatId].cwd) ? s.activeChatId : null;
    chatId ??= Object.values(s.chats).find((c) => inside(c.cwd))?.chatId ?? null;
    if (!chatId) {
      const row = s.recentChats.find((r) => inside(r.cwd));
      if (row) {
        await get().openStoredChat(row);
        chatId = row.chat_id;
      }
    }
    if (!chatId) {
      const ws = s.workspaces.find((w) => inside(w.path));
      chatId = get().newChat(ws?.path ?? m.path.slice(0, m.path.lastIndexOf('/')));
    }
    const cwd = get().chats[chatId]?.cwd.replace(/\/+$/, '') ?? '';
    const shown = cwd && m.path.startsWith(cwd + '/') ? m.path.slice(cwd.length + 1) : m.path;
    const where = `${shown}:${m.startLine}${m.endLine > m.startLine ? `-${m.endLine}` : ''}`;
    const text = m.text ? `\`${where}\`\n\`\`\`${m.language ?? ''}\n${m.text.replace(/\n$/, '')}\n\`\`\`\n` : `\`${where}\` `;
    set({ activeChatId: chatId, view: 'chat' });
    syncUrl('chat', chatId);
    updChat(chatId, () => ({ prefill: { text, nonce: Date.now(), append: true } }));
  }

  /** Work mode keeps private chats quiet too: no desktop notification naming them. */
  function notifiable(chatId: string): boolean {
    const s = get();
    const c = s.chats[chatId];
    return !(s.workMode && c && isPrivateCwd(c.cwd, s.privateFolders));
  }

  /** Single dispatcher for live WS messages AND replayed DB events (same shapes). */
  function dispatch(m: any): void {
    if (m?._seq && m.chatId) {
      updChat(m.chatId, (c) => ({ lastSeq: Math.max(c.lastSeq, m._seq) }));
    } else if (m?.id && m.chatId) {
      updChat(m.chatId, (c) => ({ lastSeq: Math.max(c.lastSeq, m.id) }));
    }
    switch (m.type) {
      case 'chat.started':
        // running state is owned by sends/results — a (re)started engine isn't mid-turn
        // a live start is a session that exists; a replayed one says nothing about today
        updChat(m.chatId, (c) => ({ sessionId: m.sessionId, error: null, ...(c.replaying ? {} : { historyOnly: false }) }));
        break;
      case 'server.draining':
        get().toast('The server is restarting once the current answer finishes.');
        break;
      case 'chat.event':
        handleEvent(m.chatId, m.event);
        // live only (`_seq`; a replay carries `id`): an answer finished while you were away
        if (m._seq && m.event?.type === 'result' && !m.event.parent_tool_use_id && notifiable(m.chatId) && !get().chats[m.chatId]?.apiRunning) {
          const c = get().chats[m.chatId];
          notifyIfHidden(
            m.event.is_error ? 'Claude stopped' : 'Claude finished',
            c?.title || 'a chat',
            `done-${m.chatId}`,
            () => void get().openChatById(m.chatId),
          );
        }
        break;
      case 'chat.user_message':
        // replayed user message — skip if we already have it (optimistic local add)
        updChat(m.chatId, (c) => {
          const dup = c.items.slice(-6).some((it) => it.kind === 'user' && it.text === m.text);
          return dup
            ? {}
            : {
                items: [...c.items, { kind: 'user', key: `um${m.id ?? c.items.length}`, text: m.text, ...(m.uuid ? { uuid: m.uuid } : {}) }],
                running: true,
              };
        });
        break;
      case 'chat.user_ack':
        // the server's id for a message just sent: the newest matching bubble without one takes it
        updChat(m.chatId, (c) => {
          const items = [...c.items];
          for (let i = items.length - 1; i >= 0; i--) {
            const it = items[i];
            if (it.kind === 'user' && !it.uuid && it.text === m.text) {
              items[i] = { ...it, uuid: m.uuid };
              return { items };
            }
          }
          return {};
        });
        break;
      case 'vscode.selection':
        // "Ask Claude about this" in VS Code: quote it into the composer of the chat that works on that file
        void deliverSelection(m);
        break;
      case 'chat.mcp_status':
        updChat(m.chatId, () => ({ mcp: { servers: m.servers ?? null, error: m.error, at: Date.now() } }));
        break;
      case 'chat.rewind_result': {
        const done = rewindWaiters.get(m.requestId);
        if (done) {
          rewindWaiters.delete(m.requestId);
          done(m as RewindResult);
        }
        break;
      }
      case 'chat.forked':
        // the first row of a branch's own history — where it split off, and from what
        updChat(m.chatId, (c) =>
          c.items.some((it) => it.key === `fk${m.id}`)
            ? {}
            : {
                items: [
                  ...c.items,
                  {
                    kind: 'info',
                    key: `fk${m.id}`,
                    text:
                      `Branched from “${m.fromTitle ?? 'another chat'}” — changes Claude made to files after this point are not undone.` +
                      // no fork point on disk (compacted, cleaned up, an API answer): the branch
                      // runs a fresh session that is handed the history above as text
                      (!m.resume && c.items.length > 0
                        ? ' This point is no longer in the original session, so the branch starts a fresh session with the history above as text (earlier tool results are not carried over).'
                        : ''),
                  },
                ],
              },
        );
        break;
      case 'chat.permission_request': {
        if (m._seq && notifiable(m.chatId)) {
          const c = get().chats[m.chatId];
          notifyIfHidden('Claude needs your OK', `${m.toolName ?? 'A tool'} in ${c?.title || 'a chat'}`, `perm-${m.chatId}`, () =>
            void get().openChatById(m.chatId),
          );
        }
        const p: PermRequest = { requestId: m.requestId, toolName: m.toolName, input: m.input, suggestions: m.suggestions ?? [] };
        updChat(m.chatId, (c) =>
          c.perms.some((x) => x.requestId === p.requestId) ? {} : { perms: [...c.perms, p] },
        );
        break;
      }
      case 'chat.fallback':
        // the API fallback's own lifecycle; its answer arrives as ordinary chat.events
        if (m.status === 'started') {
          updChat(m.chatId, () => ({ running: true, apiRunning: true, error: null, notice: null }));
        } else if (m.status === 'failed') {
          updChat(m.chatId, () => ({ running: false, apiRunning: false, live: '', error: `API fallback failed: ${m.error ?? 'unknown error'}` }));
        } else if (m.status === 'stopped') {
          updChat(m.chatId, () => ({ running: false, apiRunning: false, live: '', notice: String(m.error ?? '') }));
        } else if (m.status === 'refused') {
          // only "already answering" keeps API mode on; a misclick or a missing key must
          // not leave the next message silently billed. A refusal undoes our own
          // optimistic start, never another run or a stalled Claude Code turn.
          updChat(m.chatId, (c) => ({
            viaApi: m.reason === 'busy' ? c.viaApi : false,
            notice: String(m.error ?? ''),
            ...(c.apiRunning && m.reason !== 'busy' ? { running: false, apiRunning: false } : {}),
          }));
        }
        break;
      case 'chat.permission_cancelled':
      case 'chat.permission_resolved':
        updChat(m.chatId, (c) => ({ perms: c.perms.filter((p) => p.requestId !== m.requestId) }));
        break;
      case 'chat.stalled':
        updChat(m.chatId, () => ({ notice: m.error }));
        break;
      case 'chat.resent':
        // a stale resume ate the last message; the fresh session is answering it now
        updChat(m.chatId, () => ({ running: true, error: null }));
        break;
      case 'chat.error': {
        // process-lifecycle deaths are self-healing — show a soft notice, never a red crash
        const friendly = /exited with code|process ended|only prompt commands|No conversation found|No message found with message\.uuid/i.test(String(m.error ?? ''));
        updChat(m.chatId, () =>
          friendly
            ? { notice: 'The session process ended — it restarts automatically; just keep chatting.', running: false }
            : { error: m.error, running: false },
        );
        break;
      }
      case 'chat.closed':
        // background tasks die with the process
        updChat(m.chatId, () => ({ running: false, bgTasks: [] }));
        break;
      case 'chat.context':
        updChat(m.chatId, () => ({
          context: { totalTokens: m.totalTokens ?? null, maxTokens: m.maxTokens ?? null, percentage: m.percentage ?? null },
        }));
        break;
      case 'chat.deleted':
        // another tab (or this one) deleted it — the chat no longer exists anywhere
        forgetChat(m.chatId);
        break;
      case 'chat.meta':
        updChat(m.chatId, (c) => ({
          commands: m.commands ?? [],
          models: m.models ?? [],
          // the engine reports what the process was actually spawned with — if effort
          // could not be applied (vendored CLI), the selector must not claim otherwise
          effort: m.settings ? m.settings.effort : c.effort,
        }));
        break;
      case 'chat.effort':
        // 'pending' = a turn is running, so the new level lands on the next spawn
        updChat(m.chatId, () => ({ effort: m.effort ?? '' }));
        break;
      case 'config.changed':
        set((s) => ({ configVersion: s.configVersion + 1 }));
        break;
      case 'file.changed': {
        // a watched file moved under us — reload it unless the user is mid-edit
        const f = get().openFiles.find((x) => x.path === m.path);
        if (f && !f.dirty) void get().refreshFile(m.path);
        // mid-edit: say so (a save would overwrite it) — unless it is our own save landing
        else if (f && Date.now() - (recentSaves.get(m.path) ?? 0) > 3000) updFile(m.path, () => ({ stale: true }));
        break;
      }
      case 'error':
        if (m.chatId) updChat(m.chatId, () => ({ error: m.error, running: false }));
        else console.warn('server error:', m);
        break;
    }
  }

  /** Every persisted event after `after`. The server caps one response (5000 rows) and a
   *  subagent fan-out writes thousands, so a single GET could stop mid-turn — before the
   *  `result` that clears an answered question card, and before the answer itself. */
  async function eventsAfter(chatId: string, after: number): Promise<any[]> {
    let all: any[] = [];
    for (;;) {
      const page = await api.get<any[]>(`/api/chats/${chatId}/events?after=${after}`);
      all = all.concat(page);
      const last = Number(page[page.length - 1]?.id);
      if (!(last > after)) return all;
      after = last;
    }
  }

  /** After reconnect: pull anything persisted while we were away. */
  async function catchUp(): Promise<void> {
    for (const c of Object.values(get().chats)) {
      try {
        const events = await eventsAfter(c.chatId, c.lastSeq);
        batched(() => {
          for (const ev of events) dispatch(ev);
        });
      } catch {}
    }
  }

  /** One reload per burst — a tick with two tabs open was six GETs. */
  let plannerTimer: ReturnType<typeof setTimeout> | undefined;
  let plannerKind: 'todos' | 'events' | undefined;
  function schedulePlannerReload(get: () => Store, kind?: 'todos' | 'events'): void {
    // two different kinds inside one burst means reload both
    plannerKind = plannerTimer && plannerKind !== kind ? undefined : kind;
    clearTimeout(plannerTimer);
    plannerTimer = setTimeout(() => {
      void get().loadPlanner(plannerKind);
      plannerKind = undefined;
      plannerTimer = undefined;
    }, 250);
  }

  wsc.on((m: any) => {
    switch (m.type) {
      case 'planner.changed':
        // every tab hears this, including the one that caused it
        schedulePlannerReload(get, m.kind);
        break;
      case 'briefing.ready':
      case 'briefing.started':
      case 'briefing.read':
      case 'briefing.quest':
        void get().loadBriefing({ autoOpen: false });
        break;
      case 'briefing.settings':
        void get().loadBriefingPrefs();
        break;
      case 'news.started':
      case 'news.ready':
      case 'news.failed':
        void get().loadNewsStatus();
        void get().loadNewsArchive();
        if (m.date === get().newsDate) void get().loadNewsDay(m.date);
        // the briefing's news line shows the collector's counts
        if (m.type === 'news.ready') void get().loadBriefing({ autoOpen: false });
        break;
      case 'news.read':
        if (m.date === get().newsDate) void get().loadNewsDay(m.date);
        if (get().newsSavedLoaded) void get().loadSavedNews();
        break;
      case 'news.saved':
        if (m.date === get().newsDate) void get().loadNewsDay(m.date);
        if (m.date === get().briefing?.date) void get().loadBriefing({ autoOpen: false });
        void get().loadSavedNews();
        break;
      case 'news.settings':
        void get().loadNewsPrefs();
        break;
      case 'briefing.failed':
        // deliberately NOT a refetch: GET /api/briefing/today can start a run,
        // so refetching on failure is how a bad morning became a spawn loop.
        set((s) => (s.briefing ? { briefing: { ...s.briefing, status: s.briefing.briefing ? 'ready' : 'failed', error: m.error ?? null } } : {}));
        break;
      case '_ws.open':
        set({ wsUp: true });
        wsc.send({ type: 'sync' });
        // a tab that slept through 06:00 missed the briefing.ready broadcast
        void get().loadPlanner();
        void get().loadBriefing({ autoOpen: false });
        void get().loadNewsStatus();
        void catchUp();
        void get().loadRecentChats();
        // watchers live on the socket, so a reconnect has to re-arm every open tab
        for (const f of get().openFiles) if (!f.error) wsc.send({ type: 'file.watch', path: f.path });
        break;
      case '_ws.close':
        set({ wsUp: false });
        break;
      case 'sync.state': {
        const alive = new Set((m.chats ?? []).map((c: any) => c.chatId));
        const serverTasks = new Map<string, any[]>(
          (m.chats ?? []).filter((c: any) => Array.isArray(c.tasks)).map((c: any) => [c.chatId, c.tasks]),
        );
        set((s) => {
          const chats = { ...s.chats };
          for (const c of Object.values(chats)) {
            // the server counts an in-flight API-fallback turn as alive too
            if (c.running && !alive.has(c.chatId)) {
              chats[c.chatId] = { ...c, running: false, apiRunning: false, thinkingLive: false, notice: 'chat process ended — your next message resumes the session' };
            }
            // a replay can leave tasks that died with their process on screen
            if (!alive.has(c.chatId) && chats[c.chatId].bgTasks?.length) chats[c.chatId] = { ...chats[c.chatId], bgTasks: [] };
            // the server's list is the truth for a live process — a reload or a second
            // device sees the subagents that are still running (an older server sends none)
            const st = serverTasks.get(c.chatId);
            if (st) chats[c.chatId] = { ...chats[c.chatId], bgTasks: adoptServerTasks(chats[c.chatId].bgTasks, st) };
          }
          return { chats };
        });
        break;
      }
      default:
        dispatch(m);
    }
  });

  return {
    authed: null,
    wsUp: false,
    // Today is the home screen: the briefing, the day's todos and the calendar
    view: 'today',
    todos: [],
    calEvents: [],
    briefing: null,
    briefingOpen: false,
    briefingUnread: false,
    plannerError: null,
    toasts: [],
    calendarFeeds: [],
    syncingCalendars: false,
    briefingPrefs: null,
    newsMode: 'days',
    newsDate: localToday(),
    newsDay: null,
    newsSaved: [],
    newsSavedLoaded: false,
    newsArchive: [],
    newsStatus: null,
    newsPrefs: null,
    newsLoading: false,
    calendarRefreshMinutes: 0,
    briefingAutoOpened: false,
    navOpen: false,
    projects: [],
    sessions: {},
    chats: {},
    recentChats: [],
    chatLimit: 30,
    moreChats: false,
    archivedChats: [],
    activeChatId: null,
    novncUrl: null,
    desktopUrl: null,
    home: '',
    fileRoots: [],
    workMode: readWorkMode(),
    privateFolders: [],
    workspaces: [],
    activeWorkspaceId: readActiveWorkspace(),
    terminalRequest: null,
    reviewRoot: null,
    memoryDir: null,
    setupTab: 'memory',
    vscode: { enabled: false, available: false },
    codeFolder: null,
    fileFinderRoot: null,
    fileFinderQuery: '',
    fileFinderLine: null,
    // overwritten by /api/status the moment we are authed; these are just placeholders
    chatDefaults: { model: '', permissionMode: 'default', effort: '' },
    fallback: { enabled: false, model: '' },
    configVersion: 0,
    loadedProjects: false,
    loadedRecentChats: false,
    panelOpen: false,
    openFiles: [],
    activeFilePath: null,

    async init() {
      const me = await api.get<{ authed: boolean }>('/api/me');
      if (!me.authed) {
        set({ authed: false });
        return;
      }
      get().setAuthed(true);
      void get().loadPlanner();
      void get().loadCalendarFeeds();
      // prefs first: autoOpen is read while deciding, and reading it before it
      // loads made a setting the user explicitly asked for a coin toss
      const landing = location.pathname === '/' || location.pathname.startsWith('/today');
      void get()
        .loadBriefingPrefs()
        .finally(() => void get().loadBriefing({ autoOpen: landing }));
      // the Today notice says whether the collector is what the briefing is waiting on
      void get().loadNewsStatus();
      // restore the page from the URL
      const [, seg, id] = location.pathname.split('/');
      if (seg === '' || seg === 'today') {
        set({ view: 'today' });
      } else if (seg === 'news') {
        if (id === 'saved') get().openSavedNews();
        else get().openNews(id && /^\d{4}-\d{2}-\d{2}$/.test(id) ? id : undefined);
      } else if (seg === 'briefing' || seg === 'terminal' || seg === 'config' || seg === 'browser' || seg === 'settings' || seg === 'review' || seg === 'code') {
        set({ view: seg });
      } else if (seg === 'chat' && id) {
        void get().openChatById(id);
      }
    },
    setAuthed(v) {
      set({ authed: v });
      if (v) {
        wsc.connect();
        void get().loadProjects();
        void get().loadRecentChats();
        void get().loadWorkspaces();
        void api
          .get<{
            novncUrl: string | null;
            desktopUrl: string | null;
            home: string;
            fileRoots?: string[];
            privateFolders?: string[];
            vscode?: { enabled: boolean; available: boolean };
            chatDefaults?: ChatDefaults;
            fallback?: { enabled: boolean; model: string };
            claudeVersion?: string;
            sdkVersion?: string;
          }>('/api/status')
          .then((s) => {
            // Claude Code updates itself; the console's SDK does not. Say so once per pair.
            const cli = s.claudeVersion?.match(/^(\d+)\.(\d+)\.(\d+)/)?.[3];
            const sdk = s.sdkVersion?.match(/^(\d+)\.(\d+)\.(\d+)/)?.[3];
            const pair = `${s.claudeVersion}|${s.sdkVersion}`;
            let seen = true;
            try {
              // storage can be blocked — that must not cost the rest of /api/status
              seen = localStorage.getItem('cc.sdkNotice') === pair;
              if (!seen) localStorage.setItem('cc.sdkNotice', pair);
            } catch {}
            if (cli && sdk && Number(cli) > Number(sdk) && !seen) {
              get().toast(
                `Claude Code is ${s.claudeVersion?.split(' ')[0]}; the console's Agent SDK is ${s.sdkVersion}. Newer features need the SDK bumped to 0.3.${cli}.`,
              );
            }
            return s;
          })
          .then((s) =>
            set({
              novncUrl: s.novncUrl,
              desktopUrl: s.desktopUrl ?? null,
              home: s.home ?? '',
              fileRoots: s.fileRoots ?? [],
              privateFolders: s.privateFolders ?? [],
              vscode: s.vscode ?? { enabled: false, available: false },
              // an older server without chatDefaults keeps the placeholder
              ...(s.chatDefaults ? { chatDefaults: s.chatDefaults } : {}),
              fallback: s.fallback ?? { enabled: false, model: '' },
            }),
          )
          .catch(() => {});
      }
    },
    async loadPlanner(kind) {
      try {
        // `planner.changed` says which list moved; reloading both on every tick
        // was two GETs per tab per change for no reason.
        if (kind === 'todos') set({ todos: await api.get<Todo[]>('/api/todos') });
        else if (kind === 'events') set({ calEvents: await api.get<CalEvent[]>('/api/events') });
        else {
          const [todos, calEvents] = await Promise.all([api.get<Todo[]>('/api/todos'), api.get<CalEvent[]>('/api/events')]);
          set({ todos, calEvents });
        }
      } catch {
        // the lists are decoration if the server is unreachable; the socket banner says so
      }
    },
    async loadCalendarFeeds() {
      try {
        const r = await api.get<{ feeds: CalendarFeed[]; refreshMinutes: number }>('/api/calendar/feeds');
        set({ calendarFeeds: r.feeds ?? [], calendarRefreshMinutes: r.refreshMinutes ?? 0 });
      } catch {
        // subscriptions are optional
      }
    },
    async addCalendarFeed(url) {
      const r = await api.send<{ feeds: CalendarFeed[] }>('POST', '/api/calendar/feeds', { url });
      set({ calendarFeeds: r.feeds ?? [] });
      await get().loadPlanner('events');
      get().toast('Calendar subscribed');
    },
    async removeCalendarFeed(id) {
      const r = await api.send<{ feeds: CalendarFeed[] }>('DELETE', `/api/calendar/feeds/${id}`);
      set({ calendarFeeds: r.feeds ?? [] });
      await get().loadPlanner('events');
      get().toast('Calendar removed');
    },
    async loadBriefingPrefs() {
      try {
        set({ briefingPrefs: await api.get<BriefingPrefs>('/api/briefing/settings') });
      } catch {
        // the settings screen shows its own empty state
      }
    },
    async saveBriefingPrefs(patch) {
      const current = get().briefingPrefs;
      try {
        const next = await api.send<BriefingPrefs>('PUT', '/api/briefing/settings', { ...current, ...patch });
        set({ briefingPrefs: next });
        get().toast('Saved');
      } catch (e) {
        get().toast(apiError(e), 'error');
        throw e;
      }
    },
    async saveCalendarSettings(patch) {
      try {
        const r = await api.send<{ refreshMinutes: number }>('PUT', '/api/calendar/settings', patch);
        set({ calendarRefreshMinutes: r.refreshMinutes });
        get().toast('Saved');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    async breakdownTodo(id) {
      try {
        await api.send('POST', `/api/todos/${id}/breakdown`);
        await get().loadPlanner('todos');
        get().toast('Broken into steps');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    async markBriefingRead(item, read) {
      const date = get().briefing?.date;
      // optimistic — a checkbox that waits on the network feels broken
      set((s) =>
        s.briefing
          ? { briefing: { ...s.briefing, read: read ? [...s.briefing.read, item] : s.briefing.read.filter((i) => i !== item) } }
          : {},
      );
      try {
        await api.send('POST', '/api/briefing/read', { item, read, date });
      } catch {
        await get().loadBriefing({ autoOpen: false });
      }
    },
    async saveReflection(answer) {
      try {
        const r = await api.send<{ reflection: BriefingState['reflection']; progress: BriefingState['progress'] }>('POST', '/api/briefing/reflect', { answer });
        set((s) => (s.briefing ? { briefing: { ...s.briefing, reflection: r.reflection, progress: r.progress } } : {}));
        get().toast(answer.trim() ? 'Reflection saved' : 'Reflection cleared');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    /** "More / less like this" — optimistic, because it is a tap, not a form. */
    async reactToItem(item, title, reaction) {
      const date = get().briefing?.date;
      set((s) => {
        if (!s.briefing) return {};
        const reactions = { ...s.briefing.reactions };
        if (reaction === 0) delete reactions[item];
        else reactions[item] = reaction;
        return { briefing: { ...s.briefing, reactions } };
      });
      try {
        await api.send('POST', '/api/briefing/react', { item, title, reaction, date });
        if (reaction !== 0) get().toast(reaction > 0 ? 'More like this tomorrow' : 'Less like this tomorrow');
      } catch (e) {
        get().toast(apiError(e), 'error');
        await get().loadBriefing({ autoOpen: false });
      }
    },
    /** The briefing's chat-starter panel — no item to link, just go. */
    startChat(prompt) {
      const chatId = get().newChat(get().home || '/');
      get().sendMessage(chatId, prompt);
      get().setView('chat');
      get().setBriefingOpen(false);
    },
    /** Start a chat about an item and remember it, so the link survives a reload. */
    discussBriefingItem(item, prompt) {
      const chatId = get().newChat(get().home || '/');
      get().sendMessage(chatId, prompt);
      const date = get().briefing?.date;
      set((s) => (s.briefing ? { briefing: { ...s.briefing, links: { ...s.briefing.links, [item]: chatId } } } : {}));
      void api.send('POST', '/api/briefing/link', { item, chatId, date }).catch(() => {});
    },
    async setQuest(patch) {
      const title = get().briefing?.briefing?.quest?.title;
      try {
        const r = await api.send<{ quest: BriefingState['quest']; streak: number; done30: number }>('POST', '/api/briefing/quest', { title, ...patch });
        set((s) => (s.briefing ? { briefing: { ...s.briefing, quest: r.quest, streak: r.streak, done30: r.done30 } } : {}));
      } catch (e) {
        set({ plannerError: apiError(e) });
      }
    },
    /** Swap today's quest for one of the alternatives; the whole view comes back, quest included. */
    async swapQuest(title) {
      try {
        set({ briefing: await api.send<BriefingState>('POST', '/api/briefing/quest/swap', { title }) });
        get().toast('Swapped — the old one will not come back');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    async addBriefingNote(text) {
      try {
        const r = await api.send<{ notes: BriefingNote[] }>('POST', '/api/briefing/notes', { text });
        set((s) => (s.briefing ? { briefing: { ...s.briefing, notes: r.notes } } : {}));
        get().toast('Noted — every briefing from now on reads this');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    async removeBriefingNote(id) {
      try {
        const r = await api.send<{ notes: BriefingNote[] }>('DELETE', `/api/briefing/notes/${id}`);
        set((s) => (s.briefing ? { briefing: { ...s.briefing, notes: r.notes } } : {}));
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },

    // ---- news ----
    /** Show a day in the archive (today by default) and go there. */
    openNews(date) {
      const day = date ?? get().newsStatus?.today ?? localToday();
      set({ newsDate: day, newsMode: 'days', view: 'news', navOpen: false });
      syncUrl('news', null, day);
      void get().loadNewsDay(day);
      if (!get().newsArchive.length) void get().loadNewsArchive();
      if (!get().newsSavedLoaded) void get().loadSavedNews();
      void get().loadNewsStatus();
    },
    openSavedNews() {
      set({ newsMode: 'saved', view: 'news', navOpen: false });
      syncUrl('news', null, 'saved');
      void get().loadSavedNews();
      void get().loadNewsStatus();
    },
    async loadSavedNews() {
      try {
        const r = await api.get<{ items: SavedNewsItem[] }>('/api/news/saved');
        set({ newsSaved: r.items ?? [], newsSavedLoaded: true });
      } catch {}
    },
    /** Keep a story. Idempotent; the same title on the same day is one row wherever it was saved from. */
    async saveNewsItem(item) {
      try {
        const r = await api.send<{ saved: SavedNewsItem; existed: boolean }>('POST', '/api/news/saved', item);
        const { saved } = r;
        set((s) => ({
          newsDay: s.newsDay && s.newsDay.date === saved.date ? { ...s.newsDay, saved: { ...s.newsDay.saved, [saved.item]: saved.id } } : s.newsDay,
          briefing: s.briefing && s.briefing.date === saved.date ? { ...s.briefing, saved: { ...s.briefing.saved, [saved.item]: saved.id } } : s.briefing,
          newsSaved: s.newsSaved.some((x) => x.id === saved.id) ? s.newsSaved : [saved, ...s.newsSaved],
        }));
        get().toast(r.existed ? 'Already in News › Saved' : 'Saved — it is in News › Saved');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    async unsaveNewsItem(id) {
      try {
        const r = await api.send<{ removed: SavedNewsItem }>('DELETE', `/api/news/saved/${id}`);
        const { removed } = r;
        const drop = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== id));
        set((s) => ({
          newsSaved: s.newsSaved.filter((x) => x.id !== id),
          newsDay: s.newsDay && s.newsDay.date === removed.date ? { ...s.newsDay, saved: drop(s.newsDay.saved) } : s.newsDay,
          briefing: s.briefing && s.briefing.date === removed.date ? { ...s.briefing, saved: drop(s.briefing.saved) } : s.briefing,
        }));
        get().toast('Removed from Saved');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    async loadNewsDay(date) {
      set({ newsLoading: true });
      try {
        const day = await api.get<NewsDay>(`/api/news/day/${date}`);
        // a slow response for a day you have already left must not overwrite the one you are on
        if (get().newsDate === date) set({ newsDay: day });
      } catch (e) {
        if (get().newsDate === date) set({ newsDay: null });
        get().toast(apiError(e), 'error');
      } finally {
        set({ newsLoading: false });
      }
    },
    async loadNewsArchive() {
      try {
        const r = await api.get<{ entries: NewsArchiveEntry[] }>('/api/news/archive');
        set({ newsArchive: r.entries ?? [] });
      } catch {
        // the list is decoration if the server is unreachable
      }
    },
    async loadNewsStatus() {
      try {
        set({ newsStatus: await api.get<NewsStatus>('/api/news/status') });
      } catch {}
    },
    async collectNews(opts = {}) {
      try {
        const r = await api.send<{ running: boolean }>('POST', '/api/news/collect', opts);
        get().toast(r.running ? 'Collecting — a dozen searches, give it ten minutes or so' : 'Already collected for that day');
        await get().loadNewsStatus();
        await get().loadNewsArchive();
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
    },
    async loadNewsPrefs() {
      try {
        set({ newsPrefs: await api.get<NewsPrefs>('/api/news/settings') });
      } catch {}
    },
    async saveNewsPrefs(patch) {
      try {
        set({ newsPrefs: await api.send<NewsPrefs>('PUT', '/api/news/settings', patch) });
        get().toast('Saved');
      } catch (e) {
        get().toast(apiError(e), 'error');
        throw e;
      }
    },
    /** Optimistic: a read mark that waits on the network feels broken. `date` is the item's day; the archive day by default. */
    async markNewsRead(item, read, date = get().newsDate) {
      const slug = item.replace(/^[a-z]+:/, '');
      set((s) => ({
        newsDay:
          s.newsDay && s.newsDay.date === date
            ? { ...s.newsDay, read: read ? [...new Set([...s.newsDay.read, item])] : s.newsDay.read.filter((i) => i !== item) }
            : s.newsDay,
        newsSaved: s.newsSaved.map((x) => (x.date === date && x.item === slug ? { ...x, read: read ? 1 : 0 } : x)),
      }));
      try {
        await api.send('POST', '/api/news/read', { date, item, read });
      } catch {
        if (get().newsDate === date) await get().loadNewsDay(date);
        if (get().newsSavedLoaded) await get().loadSavedNews();
      }
    },
    /** Same as discussing a briefing item, keyed to the item's day so the link survives a reload. */
    discussNewsItem(item, prompt, date = get().newsDate) {
      const chatId = get().newChat(get().home || '/');
      get().sendMessage(chatId, prompt);
      set((s) => (s.newsDay && s.newsDay.date === date ? { newsDay: { ...s.newsDay, links: { ...s.newsDay.links, [item]: chatId } } } : {}));
      void api.send('POST', '/api/briefing/link', { item, chatId, date }).catch(() => {});
      get().setView('chat');
    },
    async refreshCalendars() {
      set({ syncingCalendars: true });
      try {
        const r = await api.send<{ feeds: CalendarFeed[] }>('POST', '/api/calendar/refresh');
        set({ calendarFeeds: r.feeds ?? [] });
        await get().loadPlanner('events');
        const total = (r.feeds ?? []).reduce((n, f) => n + f.events, 0);
        get().toast(`Calendars synced — ${total} event${total === 1 ? '' : 's'}`);
      } catch (e) {
        set({ plannerError: apiError(e) });
      } finally {
        set({ syncingCalendars: false });
      }
    },
    clearPlannerError() {
      set({ plannerError: null });
    },
    toast(text, kind = 'done') {
      const id = ++toastSeq;
      set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
    },
    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },
    // Every mutation goes through here: an optimistic edit that fails must be
    // undone by refetching, and the reason has to reach the screen. Without
    // this a failed PATCH left the checkbox ticked and a failed DELETE removed
    // a row that still existed on the server.
    async mutate(run: () => Promise<unknown>, optimistic?: () => void) {
      const before = { todos: get().todos, calEvents: get().calEvents };
      optimistic?.();
      try {
        await run();
        set({ plannerError: null });
      } catch (e) {
        set({ ...before, plannerError: apiError(e) });
        get().toast(apiError(e), 'error');
      } finally {
        await get().loadPlanner();
      }
    },
    async addTodo(text, due, priority, repeat, source) {
      await get().mutate(() =>
        api.send('POST', '/api/todos', { text, due: due ?? null, priority: priority ?? 1, repeat: repeat ?? 'none', source: source ?? 'user' }),
      );
    },
    async setTodoDone(id, done) {
      // optimistic: a checkbox that lags feels broken
      await get().mutate(
        () => api.send('PATCH', `/api/todos/${id}`, { done }),
        () => set((s) => ({ todos: s.todos.map((t) => (t.id === id ? { ...t, done: done ? 1 : 0 } : t)) })),
      );
    },
    async removeTodo(id) {
      await get().mutate(
        () => api.send('DELETE', `/api/todos/${id}`),
        () => set((s) => ({ todos: s.todos.filter((t) => t.id !== id) })),
      );
    },
    async addEvent(e) {
      await get().mutate(() => api.send('POST', '/api/events', e));
    },
    async removeEvent(id) {
      await get().mutate(
        () => api.send('DELETE', `/api/events/${id}`),
        () => set((s) => ({ calEvents: s.calEvents.filter((x) => x.id !== id) })),
      );
    },
    async loadBriefing(opts) {
      try {
        const briefing = await api.get<BriefingState>('/api/briefing/today');
        // A fresh day's briefing is "unread" until opened. It only opens ITSELF on
        // a fresh page load at / or /today — never over a chat you are in the
        // middle of, and never when `briefing.ready` lands mid-session; then the
        // Today tab gets a dot instead.
        // compare against the SERVER's date: the browser's idea of "today" can
        // differ from the configured briefing timezone
        const seen = localStorage.getItem('cc.briefing.seen');
        const unread = briefing.status === 'ready' && seen !== briefing.date;
        const allowAuto = get().briefingPrefs?.autoOpen !== false;
        // A badge or a level is announced only when it changes during this
        // session — never on first load, where everything would look new.
        const prev = get().briefing?.progress;
        if (prev && briefing.progress) {
          const had = new Set(prev.badges.filter((b) => b.earned_at).map((b) => b.id));
          for (const b of briefing.progress.badges) if (b.earned_at && !had.has(b.id)) get().toast(`Badge earned — ${b.name}`);
          if (briefing.progress.level > prev.level) get().toast(`Level ${briefing.progress.level}`);
        }
        set((s) => ({
          briefing,
          briefingUnread: unread,
          briefingOpen: s.briefingOpen || (unread && !!opts?.autoOpen && allowAuto),
          briefingAutoOpened: s.briefingAutoOpened || (unread && !!opts?.autoOpen && allowAuto),
        }));
      } catch {
        // no briefing is not an error worth a banner
      }
    },
    async regenerateBriefing() {
      // the server keeps the last good briefing while it works, so only the
      // status changes here
      set((s) => (s.briefing ? { briefing: { ...s.briefing, status: 'regenerating', error: null } } : {}));
      try {
        const briefing = await api.send<BriefingState>('POST', '/api/briefing/regenerate');
        set({ briefing });
        // the server returns as soon as the run starts; briefing.ready arrives
        // over the socket whenever it finishes
        get().toast('Writing your briefing — it searches the web, so this takes a few minutes');
      } catch (e) {
        // 429 (too soon) or a failed run — the previous briefing is still there
        set((s) => (s.briefing ? { briefing: { ...s.briefing, status: s.briefing.briefing ? 'ready' : 'failed', error: apiError(e) } } : {}));
      }
    },
    setBriefingOpen(open) {
      const date = get().briefing?.date;
      if (date && get().briefing?.status === 'ready') localStorage.setItem('cc.briefing.seen', date);
      set({ briefingOpen: open, briefingUnread: false, ...(open ? {} : { briefingAutoOpened: false }) });
    },
    /** Same bookkeeping as opening the modal, without opening the modal — the
        Briefing tab on Today is now the primary place this happens. */
    markBriefingSeen() {
      const date = get().briefing?.date;
      if (date && get().briefing?.status === 'ready') localStorage.setItem('cc.briefing.seen', date);
      set({ briefingUnread: false });
    },
    setView(v) {
      if (v === 'news') {
        if (get().newsMode === 'saved') get().openSavedNews();
        else get().openNews(get().newsDate);
        return;
      }
      // picking a view on a phone means the drawer has done its job; the Review tab on
      // its own shows the workspace (openReview sets a specific folder right after)
      set({ view: v, navOpen: false, ...(v === 'review' ? { reviewRoot: null } : {}) });
      syncUrl(v, get().activeChatId);
    },
    setNavOpen(open) {
      set({ navOpen: open });
    },
    async loadWorkspaces() {
      try {
        const workspaces = await api.get<Workspace[]>('/api/workspaces');
        const active = get().activeWorkspaceId;
        // a workspace removed on another device must not keep scoping this one
        const keep = active && workspaces.some((w) => w.id === active) ? active : null;
        set({ workspaces, activeWorkspaceId: keep });
        if (keep !== active) storeActiveWorkspace(keep);
        // the first chat list loaded before the workspaces did, so it was not scoped yet
        if (keep !== active || keep) void get().loadRecentChats();
      } catch {}
    },
    async saveWorkspaces(list) {
      try {
        const workspaces = await api.send<Workspace[]>('PUT', '/api/workspaces', { workspaces: list });
        set({ workspaces });
        if (get().activeWorkspaceId && !workspaces.some((w) => w.id === get().activeWorkspaceId)) get().setActiveWorkspace(null);
        return true;
      } catch (e) {
        get().toast(apiError(e), 'error');
        return false;
      }
    },
    setActiveWorkspace(id) {
      storeActiveWorkspace(id);
      set({ activeWorkspaceId: id, chatLimit: 30, reviewRoot: null });
      void get().loadRecentChats();
    },
    openCode(folder) {
      get().setView('code');
      if (folder !== undefined) set({ codeFolder: folder });
    },
    async openInVSCode(path, line) {
      const s = get();
      // the folder VS Code should show it in: the workspace holding it, else its own folder
      const ws = s.workspaces.find((w) => path === w.path || path.startsWith(w.path + '/'));
      try {
        const r = await api.send<{ opened: boolean; folder?: string }>('POST', '/api/vscode/open', { path, line, folder: ws?.path });
        // not open in any window yet: the Code tab opens the folder and the file follows
        if (!r.opened) get().openCode(r.folder ?? ws?.path ?? null);
        else get().setView('code');
      } catch (e) {
        get().toast(`Couldn’t open in VS Code: ${apiError(e)}`, 'error');
      }
    },
    openReview(root) {
      get().setView('review');
      set({ reviewRoot: root }); // after setView, which clears it for a plain tab click
    },
    openMemory(dir, tab) {
      set({ memoryDir: dir, ...(tab ? { setupTab: tab } : {}) });
    },
    openFileFinder(root, query = '', line) {
      set({ fileFinderRoot: root, fileFinderQuery: query, fileFinderLine: line ?? null });
    },
    consumeTerminalRequest() {
      set({ terminalRequest: null });
    },
    openTerminalAt(cwd, mode = 'shell', label) {
      set({ terminalRequest: { mode, cwd, label: label ?? (cwd.split('/').pop() || mode), nonce: Date.now() } });
      get().setView('terminal');
    },
    setWorkMode(on) {
      storeWorkMode(on);
      set({ workMode: on });
      // leaving the private chat on screen would defeat the point
      const s = get();
      const active = s.activeChatId ? s.chats[s.activeChatId] : null;
      if (on && active && isPrivateCwd(active.cwd, s.privateFolders)) {
        // hide it; leave the screen only if the chat was what was on it
        set({ activeChatId: null, ...(s.view === 'chat' ? { view: 'today' as const } : {}) });
        if (s.view === 'chat') syncUrl('today');
      }
      void get().loadProjects();
      void get().loadRecentChats();
    },
    async loadProjects() {
      try {
        set({ projects: await api.get<ProjectInfo[]>(`/api/projects${get().workMode ? '?scope=work' : ''}`) });
      } finally {
        set({ loadedProjects: true });
      }
    },
    async loadSessions(projectId) {
      const list = await api.get<SessionSummary[]>(`/api/projects/${projectId}/sessions`);
      set((s) => ({ sessions: { ...s.sessions, [projectId]: list } }));
    },
    async loadRecentChats() {
      try {
        // one row more than shown: the only way to know whether there is another page
        const limit = get().chatLimit;
        const work = get().workMode;
        const ws = get().workspaces.find((w) => w.id === get().activeWorkspaceId) ?? null;
        const scope = (work ? '&scope=work' : '') + (ws ? `&under=${encodeURIComponent(ws.path)}` : '');
        const [rows, archivedChats] = await Promise.all([
          api.get<StoredChat[]>(`/api/chats?limit=${limit + 1}${scope}`),
          api.get<StoredChat[]>(`/api/chats?archived=1&limit=200${scope}`).catch(() => get().archivedChats),
        ]);
        if (get().chatLimit !== limit) return; // "Show more" raced this poll; its own load wins
        if (get().workMode !== work) return; // the toggle flipped mid-flight; its own load wins
        // so did the workspace (compared by id and path: a save replaces every object)
        const nowWs = get().workspaces.find((w) => w.id === get().activeWorkspaceId) ?? null;
        if ((nowWs?.id ?? null) !== (ws?.id ?? null) || (nowWs?.path ?? null) !== (ws?.path ?? null)) return;
        set({ recentChats: rows.slice(0, limit), moreChats: rows.length > limit, archivedChats });
      } catch {
      } finally {
        set({ loadedRecentChats: true });
      }
    },
    async loadMoreChats() {
      set((s) => ({ chatLimit: s.chatLimit + 50 }));
      await get().loadRecentChats();
    },
    async setArchived(chatId, archived) {
      try {
        await api.send('PATCH', `/api/chats/${chatId}`, { archived });
        get().toast(archived ? 'Archived — still searchable, and under Archived in the sidebar' : 'Moved back to Chats');
      } catch (e) {
        get().toast(apiError(e), 'error');
      }
      await get().loadRecentChats();
    },
    async openChatById(chatId) {
      const s = get();
      if (s.chats[chatId]?.items.length) {
        s.setActiveChat(chatId);
        return true;
      }
      try {
        const row =
          s.recentChats.find((r) => r.chat_id === chatId) ?? (await api.get<StoredChat>(`/api/chats/${chatId}`));
        await get().openStoredChat(row);
        return true;
      } catch {
        return false;
      }
    },
    newChat(cwd, opts = {}) {
      const chatId = `c${Date.now()}-${chatCounter++}`;
      const title = cwd.split('/').pop() || cwd;
      const defaults = get().chatDefaults;
      // The console's defaults (config.ini) win over the CLI's own settings for a NEW
      // chat; the dialog can override any of them. Every value travels with the chat
      // from here on, so a self-heal respawn reproduces the same session.
      const model = opts.model ?? defaults.model;
      const permissionMode = opts.permissionMode ?? (defaults.permissionMode || 'default');
      const effort = opts.effort ?? defaults.effort;
      const chat: ChatState = { ...emptyChat(chatId, cwd, title), permMode: permissionMode, effort, model: model || null };
      set((s) => ({ chats: { ...s.chats, [chatId]: chat }, activeChatId: chatId, view: 'chat', navOpen: false }));
      syncUrl('chat', chatId);
      wsc.send({ type: 'chat.start', chatId, cwd, model, permissionMode, effort });
      return chatId;
    },
    async resumeChat(project, session, fork = false) {
      const chatId = `c${Date.now()}-${chatCounter++}`;
      // S2: never surface a raw session id as a chat title
      const title = chatLabel({ title: session.title, prompt: session.lastPrompt, when: session.mtime });
      const defaults = get().chatDefaults;
      const chat = emptyChat(chatId, project.path ?? '', title);
      chat.permMode = defaults.permissionMode || 'default';
      chat.effort = defaults.effort;
      chat.model = defaults.model || null;
      chat.sessionId = session.id;

      // The pane opens FIRST, on skeletons. This transcript is routinely multi-megabyte
      // (8 MB of JSON is normal for a long session), and awaiting it before switching
      // views made a tap look like nothing had happened at all — for seconds, on a
      // phone, with no hover state to prove the tap landed.
      chat.replaying = true;
      set((s) => ({ chats: { ...s.chats, [chatId]: chat }, activeChatId: chatId, view: 'chat', navOpen: false }));
      syncUrl('chat', chatId);

      // A project whose real path never resolved cannot be resumed — the row that got
      // here is disabled, so this is the belt to that braces: say so, don't throw into
      // a caller that will swallow it.
      if (!project.path) {
        updChat(chatId, () => ({
          replaying: false,
          error: 'This project’s working directory could not be resolved, so the session cannot be resumed. Open it from the Terminal tab instead.',
        }));
        return chatId;
      }

      // History first, from the console's own store: the server copies the session's
      // transcript into this chat's events once, then it replays like any other chat —
      // and keeps replaying after Claude Code has deleted the transcript.
      let onDisk = true;
      try {
        await api.send('POST', `/api/chats/${chatId}/import`, { projectId: project.id, sessionId: session.id });
        const wasRunning = !!get().chats[chatId]?.running;
        const events = await eventsAfter(chatId, 0);
        batched(() => {
          for (const ev of events) dispatch(ev);
        });
        // replayed user messages flag the chat as mid-turn; nothing is running yet
        updChat(chatId, () => ({ running: wasRunning }));
      } catch (e) {
        onDisk = !/no longer on disk|404/i.test(apiError(e));
        updChat(chatId, () => ({
          notice: onDisk
            ? `could not load this session’s history (${apiError(e)}) — the session itself is fine, just keep chatting`
            : 'This session’s transcript is no longer on disk (Claude Code removes old transcripts), so there is no history to show. This is a fresh session in the same folder.',
          ...(onDisk ? {} : { sessionId: null }),
        }));
      } finally {
        updChat(chatId, () => ({ replaying: false }));
      }

      // Resuming an id whose transcript is gone only crashes the CLI and restarts it.
      wsc.send({
        type: 'chat.start',
        chatId,
        cwd: project.path,
        resume: onDisk ? session.id : undefined,
        forkSession: (onDisk && fork) || undefined,
        model: chat.model ?? '',
        permissionMode: chat.permMode,
        effort: chat.effort,
      });
      return chatId;
    },
    async openStoredChat(row) {
      const existing = get().chats[row.chat_id];
      // An in-memory entry with a rendered transcript just needs focusing. An EMPTY one
      // (stale entry, failed first load, race with sync) must fall through and replay,
      // otherwise the chat stays blank forever.
      if (existing && existing.items.length > 0) {
        set({ activeChatId: row.chat_id, view: 'chat', navOpen: false });
        syncUrl('chat', row.chat_id);
        return;
      }
      if (!existing) {
        const chat = emptyChat(row.chat_id, row.cwd, chatLabel({ title: row.title, when: row.updated_at }));
        chat.titleLocked = row.auto_title === 0;
        chat.sessionId = row.session_id;
        chat.costUsd = row.cost_usd ?? 0;
        // reopening a chat resumes it with the settings it ran with, not today's defaults
        const defaults = get().chatDefaults;
        chat.model = row.model ?? (defaults.model || null);
        chat.permMode = row.permission_mode || defaults.permissionMode || 'default';
        chat.effort = row.effort ?? defaults.effort;
        // X1: the transcript is about to be fetched — the view shows skeletons meanwhile
        chat.replaying = true;
        chat.historyOnly = row.transcript === 'missing';
        if (row.status === 'error' && row.error) chat.error = row.error;
        set((s) => ({ chats: { ...s.chats, [row.chat_id]: chat }, activeChatId: row.chat_id, view: 'chat', navOpen: false }));
      } else {
        set({ activeChatId: row.chat_id, view: 'chat', navOpen: false });
        updChat(row.chat_id, () => ({ replaying: true }));
      }
      syncUrl('chat', row.chat_id);
      try {
        // replay from this chat's cursor (0 for a fresh/blank entry) so a re-open can
        // never append events we already rendered
        const after = get().chats[row.chat_id]?.lastSeq ?? 0;
        const events = await eventsAfter(row.chat_id, after);
        batched(() => {
          for (const ev of events) dispatch(ev);
        });
        // a freshly opened row is never mid-turn; sync.state settles the rest
        if (!existing) updChat(row.chat_id, () => ({ running: false, apiRunning: false }));
        wsc.send({ type: 'sync' });
      } catch (e) {
        // never fail into a silently blank chat — say what happened
        updChat(row.chat_id, () => ({ notice: `history could not be loaded (${apiError(e)}) — close and reopen to retry` }));
      } finally {
        updChat(row.chat_id, () => ({ replaying: false }));
      }
      // Hybrid hydration: chats whose events predate the SQLite store replay to
      // nothing — the canonical ~/.claude session transcript fills the gap. No
      // bulk migration needed; the transcript IS the history of record.
      const afterReplay = get().chats[row.chat_id];
      if (afterReplay && afterReplay.items.length === 0 && row.session_id) {
        updChat(row.chat_id, () => ({ replaying: true }));
        try {
          const entries = await api.get<any[]>(
            `/api/transcript?session=${encodeURIComponent(row.session_id)}&cwd=${encodeURIComponent(row.cwd)}`,
          );
          const items: ChatItem[] = [];
          for (const en of entries) {
            for (let i = 0; i < en.content.length; i++) {
              const b = en.content[i];
              const key = `${en.uuid}:${i}`;
              if (en.synthetic && b.type === 'text') items.push({ kind: 'harness', key, text: b.text });
              else if (en.type === 'user' && b.type === 'text') items.push({ kind: 'user', key, text: b.text });
              else if (b.type === 'text') items.push({ kind: 'text', key, text: b.text });
              else if (b.type === 'thinking') items.push({ kind: 'thinking', key, text: b.thinking });
              else if (b.type === 'tool_use')
                items.push({ kind: 'tool_use', key, toolUseId: b.id, name: b.name, input: b.input, done: true });
            }
          }
          if (items.length > 0) updChat(row.chat_id, () => ({ items, notice: null }));
        } catch {
          /* no transcript either — the empty state is now honest */
        } finally {
          updChat(row.chat_id, () => ({ replaying: false }));
        }
      }
    },
    setChatSearchTarget(chatId, text) {
      updChat(chatId, () => ({ searchTarget: { text, nonce: Date.now() } }));
    },
    async forkChat(chatId, afterMessageId, opts) {
      let row: StoredChat;
      try {
        row = await api.send<StoredChat>('POST', `/api/chats/${encodeURIComponent(chatId)}/fork`, {
          afterMessageId,
          kind: opts.kind,
        });
      } catch (e) {
        get().toast(`Couldn’t branch this chat: ${apiError(e)}`, 'error');
        return null;
      }
      await get().openStoredChat(row);
      void get().loadRecentChats();
      if (opts.resend) get().sendMessage(row.chat_id, opts.resend);
      else if (opts.prefill) updChat(row.chat_id, () => ({ prefill: { text: opts.prefill!, nonce: Date.now() } }));
      return row.chat_id;
    },
    clearPrefill(chatId) {
      updChat(chatId, () => ({ prefill: null }));
    },
    rewindFiles(chatId, uuid, dryRun) {
      const c = get().chats[chatId];
      const requestId = `rw${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise<RewindResult>((resolve) => {
        rewindWaiters.set(requestId, resolve);
        setTimeout(() => {
          if (rewindWaiters.delete(requestId)) resolve({ canRewind: false, error: 'No answer from the server — try again.' });
        }, 30_000);
        // carries what a self-heal needs, like chat.send: a dead session is restarted first
        wsc.send({
          type: 'chat.rewind_files',
          chatId,
          uuid,
          dryRun,
          requestId,
          cwd: c?.cwd,
          resume: c?.sessionId ?? undefined,
          model: c?.model ?? undefined,
          permissionMode: c?.permMode || 'default',
          effort: c?.effort ?? '',
        });
      });
    },
    sendMessage(chatId, text) {
      const before = get().chats[chatId];
      // the API worker answers one turn at a time and has no queue to wait in
      if (before?.viaApi && before.running) {
        updChat(chatId, () => ({ notice: 'Wait for the API answer to finish before sending the next message.' }));
        return false;
      }
      updChat(chatId, (c) => ({
        // CP2: a message typed mid-turn is queued, not sent — say so on the bubble
        items: [...c.items, { kind: 'user', key: `u${Date.now()}`, text, queued: c.running || undefined }],
        running: true,
        ...(c.viaApi ? { apiRunning: true } : {}),
        error: null,
        notice: null,
        // first message names an unnamed chat — mirrors the server's auto_title lock,
        // so a renamed or already-named chat is never re-titled locally
        title: !c.titleLocked && c.items.length === 0 ? text.slice(0, 42) : c.title,
        titleLocked: true,
      }));
      const c = get().chats[chatId];
      if (c?.viaApi) {
        wsc.send({ type: 'chat.fallback', chatId, text, model: c.model ?? undefined, effort: c.effort ?? '' });
        return true;
      }
      wsc.send({
        type: 'chat.send',
        chatId,
        text,
        cwd: c?.cwd,
        resume: c?.sessionId ?? undefined,
        model: c?.model ?? undefined,
        // always explicit, 'default' included: a missing mode means "console default" to
        // the server, which is bypass — a "manual (ask)" chat must never respawn as that
        permissionMode: c?.permMode || 'default',
        // always sent, '' included: a respawn must not silently pick the config default
        // when this chat was deliberately left on the CLI's own effort level
        effort: c?.effort ?? '',
      });
      return true;
    },
    continueViaApi(chatId) {
      const c = get().chats[chatId];
      if (!c || c.apiRunning) return;
      updChat(chatId, () =>
        c.running
          ? // a stall: Claude Code's turn is still in flight — the server stops it first
            { viaApi: true, error: null, notice: 'Stopping Claude Code and asking the API…' }
          : { viaApi: true, running: true, apiRunning: true, error: null, notice: null },
      );
      wsc.send({ type: 'chat.fallback', chatId, model: c.model ?? undefined, effort: c.effort ?? '' });
    },
    setViaApi(chatId, on) {
      updChat(chatId, () => ({ viaApi: on }));
    },
    setChatModel(chatId, model) {
      set((s) => {
        const c = s.chats[chatId];
        return c ? { chats: { ...s.chats, [chatId]: { ...c, model: model || null } } } : s;
      });
      wsc.send({ type: 'chat.set_model', chatId, model: model || undefined });
    },
    setPermMode(chatId, mode) {
      set((s) => {
        const c = s.chats[chatId];
        return c ? { chats: { ...s.chats, [chatId]: { ...c, permMode: mode } } } : s;
      });
      wsc.send({ type: 'chat.set_permission_mode', chatId, mode });
    },
    setEffort(chatId, effort) {
      const running = get().chats[chatId]?.running;
      updChat(chatId, () => ({
        effort,
        // Effort is a spawn-time CLI flag, so the server respawns the session with
        // `resume` to apply it — instant when idle, deferred when a turn is in flight.
        // Say which, instead of letting the change look like it did nothing.
        notice: running
          ? `effort → ${effort || 'settings default'}; applies when this turn finishes`
          : `effort → ${effort || 'settings default'} (session restarted, history kept)`,
      }));
      wsc.send({ type: 'chat.set_effort', chatId, effort });
    },
    async renameChat(chatId, title) {
      const t = title.trim().slice(0, 120);
      if (!t) return;
      set((s) => {
        const c = s.chats[chatId];
        return {
          ...(c ? { chats: { ...s.chats, [chatId]: { ...c, title: t, titleLocked: true } } } : {}),
          recentChats: s.recentChats.map((r) => (r.chat_id === chatId ? { ...r, title: t, auto_title: 0 } : r)),
        };
      });
      await api.send('PATCH', `/api/chats/${chatId}`, { title: t }).catch(() => {});
    },
    async togglePin(chatId, pinned) {
      set((s) => ({ recentChats: s.recentChats.map((r) => (r.chat_id === chatId ? { ...r, pinned: pinned ? 1 : 0 } : r)) }));
      await api.send('PATCH', `/api/chats/${chatId}`, { pinned }).catch(() => {});
      void get().loadRecentChats();
    },
    interrupt(chatId) {
      wsc.send({ type: 'chat.interrupt', chatId });
    },
    answerPermission(chatId, requestId, allow, always, answers, message) {
      updChat(chatId, (c) => ({ perms: c.perms.filter((p) => p.requestId !== requestId) }));
      wsc.send({ type: 'chat.permission', chatId, requestId, allow, always, answers, message });
    },
    closeChat(chatId) {
      wsc.send({ type: 'chat.close', chatId });
      const wasActive = get().activeChatId === chatId;
      set((s) => {
        const chats = { ...s.chats };
        delete chats[chatId];
        return { chats, activeChatId: s.activeChatId === chatId ? nextVisibleChat(chats) : s.activeChatId };
      });
      // the URL must not keep pointing at the closed chat (a reload would reopen it)
      if (wasActive && get().view === 'chat') syncUrl('chat', get().activeChatId);
      void get().loadRecentChats();
    },
    async deleteChat(chatId) {
      // Server first, and errors propagate: a delete that quietly failed while the row
      // vanished from the list would be indistinguishable from one that worked.
      await api.send('DELETE', `/api/chats/${chatId}`);
      forgetChat(chatId); // the chat.deleted broadcast repeats this for the other tabs
      void get().loadRecentChats();
    },
    setActiveChat(id) {
      set({ activeChatId: id, view: 'chat', navOpen: false });
      syncUrl('chat', id);
    },

    /* ---- file preview panel ---- */

    setPanelOpen(open) {
      set({ panelOpen: open });
    },
    setActiveFile(path) {
      set((s) => (s.openFiles.some((f) => f.path === path) ? { activeFilePath: path, panelOpen: true } : s));
    },
    async openFile(rawPath, opts) {
      const home = get().home;
      // the server expands `~` too, but doing it here keeps tab identity stable
      const path =
        rawPath === '~' && home ? home : rawPath.startsWith('~/') && home ? home + rawPath.slice(1) : rawPath;

      // the panel lives inside the chat column
      if (get().view !== 'chat') get().setView('chat');

      const gotoLine = opts?.line && opts.line > 0 ? { line: Math.floor(opts.line), nonce: Date.now() } : null;
      if (get().openFiles.some((f) => f.path === path)) {
        set({ activeFilePath: path, panelOpen: true });
        if (gotoLine) updFile(path, () => ({ gotoLine }));
        return;
      }

      const tab: OpenFile = {
        gotoLine,
        path,
        kind: 'text',
        content: null,
        mtimeMs: 0,
        size: 0,
        truncated: false,
        dirty: false,
        draft: '',
        loading: true,
        error: null,
      };
      set((s) => ({ openFiles: [...s.openFiles, tab], activeFilePath: path, panelOpen: true }));

      const view = await api.get<FileView>(`/api/file?path=${encodeURIComponent(path)}`).catch((e: unknown) => {
        updFile(path, () => ({ loading: false, error: apiError(e) }));
        return null;
      });
      if (!view) return;

      // the server resolves symlinks — re-key the tab on the canonical path so
      // file.changed and file.unwatch always talk about the same file
      const { path: real, kind, content, mtimeMs, size, truncated, entries } = view;
      if (real !== path && get().openFiles.some((f) => f.path === real)) {
        set((s) => ({ openFiles: s.openFiles.filter((f) => f.path !== path), activeFilePath: real }));
        void get().refreshFile(real);
        return;
      }
      set((s) => ({
        openFiles: s.openFiles.map((f) =>
          f.path === path
            ? {
                ...f,
                path: real,
                kind,
                content,
                mtimeMs,
                size,
                truncated,
                entries,
                draft: content ?? '',
                dirty: false,
                loading: false,
                error: null,
              }
            : f,
        ),
        activeFilePath: s.activeFilePath === path ? real : s.activeFilePath,
      }));
      wsc.send({ type: 'file.watch', path: real });
      // in-place folder navigation: the old tab bows out once the new one is live
      if (opts?.replace && opts.replace !== real) get().closeFile(opts.replace);
    },
    closeFile(path) {
      wsc.send({ type: 'file.unwatch', path });
      set((s) => {
        const openFiles = s.openFiles.filter((f) => f.path !== path);
        const activeFilePath =
          s.activeFilePath === path ? openFiles[openFiles.length - 1]?.path ?? null : s.activeFilePath;
        return { openFiles, activeFilePath, panelOpen: s.panelOpen && openFiles.length > 0 };
      });
    },
    setFileDraft(path, draft) {
      updFile(path, () => ({ draft, dirty: true, error: null }));
    },
    async saveFile(path, opts) {
      const f = get().openFiles.find((x) => x.path === path);
      if (!f) return;
      const content = f.draft;
      recentSaves.set(path, Date.now()); // our own write's file.changed is not "changed on disk"
      try {
        const res = await api.send<{ ok: boolean; path: string; mtimeMs: number }>('PUT', '/api/file/save', {
          path,
          content,
          // the server refuses (409) if the file moved on since we loaded it — unless forced
          ...(opts?.force || !f.mtimeMs ? {} : { mtimeMs: f.mtimeMs }),
        });
        // typing that went on during the save stays unsaved (and guarded)
        updFile(path, (cur) => ({
          content,
          dirty: cur.draft !== content,
          mtimeMs: res.mtimeMs,
          error: null,
          conflict: false,
          stale: false,
        }));
      } catch (e) {
        const conflict = /^409\b/.test(e instanceof Error ? e.message : '');
        updFile(path, () => ({ error: apiError(e), ...(conflict ? { conflict: true } : {}) }));
      }
    },
    async refreshFile(path, opts) {
      if (!get().openFiles.some((f) => f.path === path)) return;
      if (opts?.discard) updFile(path, () => ({ dirty: false, conflict: false, stale: false }));
      try {
        const view = await api.get<FileView>(`/api/file?path=${encodeURIComponent(path)}`);
        updFile(path, (f) => ({
          kind: view.kind,
          content: view.content,
          mtimeMs: view.mtimeMs,
          size: view.size,
          truncated: view.truncated,
          entries: view.entries,
          draft: f.dirty ? f.draft : view.content ?? '',
          loading: false,
          error: null,
          ...(f.dirty ? {} : { conflict: false, stale: false }),
        }));
      } catch (e) {
        updFile(path, () => ({ loading: false, error: apiError(e) }));
      }
    },
  };
});

function renderToolResult(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content.map((b: any) => (b?.type === 'text' ? b.text : `[${b?.type ?? 'block'}]`)).join('\n');
  return JSON.stringify(content ?? '', null, 2);
}
