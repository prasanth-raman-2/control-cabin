export interface ProjectInfo {
  id: string;
  path: string | null;
  sessionCount: number;
  lastActivity: string | null;
}

export interface SessionSummary {
  id: string;
  projectId: string;
  title: string | null;
  lastPrompt: string | null;
  mtime: string;
  sizeBytes: number;
}

export interface ChatSearchHit {
  projectId: string;
  sessionId: string;
  cwd: string | null;
  title: string | null;
  lastPrompt: string | null;
  mtime: string;
  role: 'user' | 'assistant' | 'title';
  snippet: string;
  matchText: string;
  /** the console chat that owns this conversation — open it rather than resuming a copy */
  chatId?: string | null;
}

export interface ChatSearchResponse {
  indexing: boolean;
  progress: { done: number; total: number };
  hits: ChatSearchHit[];
}

export interface PermRequest {
  requestId: string;
  toolName: string;
  input: unknown;
  suggestions: unknown[];
}

export type ChatItem =
  /** `queued` = sent while a turn was already running; cleared once the turn reaches it (CP2) */
  /** `uuid`: the id the CLI keeps this message's file checkpoint under — "Restore files" needs it */
  | { kind: 'user'; key: string; text: string; queued?: boolean; uuid?: string }
  /** synthetic: written by the CLI itself, not the model ("You've hit your session limit · …") */
  | { kind: 'text'; key: string; text: string; synthetic?: boolean }
  | { kind: 'thinking'; key: string; text: string }
  | {
      kind: 'tool_use';
      key: string;
      toolUseId: string;
      name: string;
      input: unknown;
      result?: string;
      isError?: boolean;
      done: boolean;
      /** number of nested subagent events observed under this tool call */
      subCount?: number;
    }
  | { kind: 'info'; key: string; text: string }
  | { kind: 'harness'; key: string; text: string };

/** Query.rewindFiles: what restoring the files to before a message changes (or changed). */
export interface RewindResult {
  canRewind: boolean;
  error?: string;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
}

/** A background subagent or shell that outlives the turn that started it. */
export interface BgTask {
  taskId: string;
  /** local_agent | local_bash | … */
  type: string;
  subagentType?: string;
  description: string;
  /** when this client first saw it (the SDK sends no start time) */
  seenAt: number;
  /** latest progress line (task_progress summary, or the tool it is using) */
  activity?: string;
  toolUses?: number;
  /** the Agent tool call that launched it — its subagent events carry this as parent_tool_use_id */
  toolUseId?: string;
  /** false while the launching tool call blocks on it (a foreground subagent) */
  background?: boolean;
  /** what the agent was asked */
  prompt?: string;
}

/** One step a subagent took, for the running-agents dock (newest last, capped). */
export interface AgentStep {
  kind: 'tool' | 'text';
  /** tool name for `tool` */
  name?: string;
  text: string;
}

export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint: string;
}

export interface ModelOptionInfo {
  value: string;
  displayName: string;
  description: string;
}

/** GET /api/status → what a brand-new chat should start with (server config). */
export interface ChatDefaults {
  model: string;
  permissionMode: string;
  effort: string;
}

export interface StoredChat {
  chat_id: string;
  session_id: string | null;
  cwd: string;
  title: string | null;
  model: string | null;
  /** the permission mode / effort this chat last ran with (null = console default) */
  permission_mode?: string | null;
  effort?: string | null;
  status: 'running' | 'idle' | 'error' | 'closed';
  pinned?: number;
  /** 0 once the title is locked (named by the first message, or renamed by hand) */
  auto_title?: number;
  cost_usd: number;
  error: string | null;
  updated_at: number;
  archived?: number;
  /** 'missing': Claude Code has deleted the session's transcript — the next message
   *  continues in a fresh session from the history stored here. null: never had a session. */
  transcript?: 'present' | 'missing' | null;
}

/** GET /api/storage — what the console keeps on disk, and the monthly housekeeping. */
export interface StorageReport {
  database: { bytes: number; chats: number; archived: number; events: number };
  backup: { bytes: number; at: number | null };
  searchIndex: { bytes: number };
  streamDump: { bytes: number };
  uploads: { bytes: number; files: number };
  transcripts: { bytes: number; files: number; automated: { bytes: number; files: number }; retentionDays: number };
  archive: { bytes: number; files: number; dir: string };
  maintenance: {
    enabled: boolean;
    day: number;
    hour: number;
    running: boolean;
    last: { month: string; status: 'running' | 'done' | 'failed'; started_at: number; finished_at: number | null; error: string | null } | null;
  };
}

export type FileKind =
  | 'markdown'
  | 'code'
  | 'image'
  | 'text'
  | 'binary'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'html'
  | 'csv'
  | 'dir';

export interface DirEntry {
  name: string;
  dir: boolean;
  size: number;
  mtimeMs: number;
}

/** GET /api/file response (server/src/fileview.ts). */
export interface FileView {
  path: string;
  kind: FileKind;
  size: number;
  mtimeMs: number;
  content: string | null;
  truncated: boolean;
  /** present only for kind 'dir' — the explorer listing */
  entries?: DirEntry[];
}

/** One tab in the file preview panel: the server's view plus local editor state. */
/** GET /api/workspaces — a folder someone works in, pinned at the top of the sidebar. */
export interface Workspace {
  id: string;
  name: string;
  path: string;
}

export interface OpenFile {
  path: string;
  kind: string;
  content: string | null;
  mtimeMs: number;
  size: number;
  truncated: boolean;
  /** explorer listing when this tab is a directory */
  entries?: DirEntry[];
  /** draft differs from content — a save is pending */
  dirty: boolean;
  draft: string;
  loading: boolean;
  error: string | null;
  /** a save was refused: the file changed on disk since it was loaded (`error` says so) */
  conflict?: boolean;
  /** the file changed on disk while it had unsaved edits here */
  stale?: boolean;
  /** jump the code view to this 1-based line; `nonce` re-triggers the same line */
  gotoLine?: { line: number; nonce: number } | null;
}

export interface ChatState {
  chatId: string;
  sessionId: string | null;
  cwd: string;
  title: string;
  /** mirrors the DB's auto_title lock: true once this chat has a title worth keeping */
  titleLocked: boolean;
  items: ChatItem[];
  searchTarget?: { text: string; nonce: number } | null;
  /** live subagents (foreground and background) and background shells — kept current by the
   *  `task_*` events, `background_tasks_changed` (background set), and the server's own
   *  list in `sync.state`, which is the truth after a reload */
  bgTasks?: BgTask[];
  /** the last steps of each subagent, by the Agent tool call's id */
  agentFeed?: Record<string, AgentStep[]>;
  /** how full the context window was after the last turn (`chat.context`) */
  context?: { totalTokens: number | null; maxTokens: number | null; percentage: number | null } | null;
  /** the subscription's usage-limit state (`rate_limit_event`) */
  rateLimit?: { status: string; resetsAt?: number; type?: string; utilization?: number } | null;
  /** MCP servers as the session sees them (asked for from the info menu) */
  mcp?: { servers: { name: string; status: string; error?: string; tools?: number }[] | null; error?: string; at: number } | null;
  /** text the composer takes once — an "edit" branch opens holding the message to rework;
   *  `append` adds it after what is typed (a selection sent from VS Code) */
  prefill?: { text: string; nonce: number; append?: boolean } | null;
  live: string; // streaming text buffer
  running: boolean; // a turn is in flight
  /** X1: a stored chat is fetching + replaying its transcript — show skeletons, not a blank pane */
  replaying?: boolean;
  /** the session's transcript is gone from ~/.claude: the next message starts a fresh session from stored history */
  historyOnly?: boolean;
  thinkingLive: boolean; // a thinking block is currently streaming
  perms: PermRequest[];
  costUsd: number;
  model: string | null;
  error: string | null;
  /** non-fatal banner (stall warnings, limit notices) */
  notice: string | null;
  /** replay cursor: highest persisted event id seen for this chat */
  lastSeq: number;
  /** per assistant-message-id count of content blocks already consumed —
   *  the SDK emits one `assistant` event per block, all with the same message id */
  blockSeen: Record<string, number>;
  permMode: string;
  /** '' = whatever ~/.claude/settings.json says; otherwise low|medium|high|xhigh|max */
  effort: string;
  commands: SlashCommandInfo[];
  models: ModelOptionInfo[];
  /** API-fallback mode: sends go through the Anthropic API (billed per token, no tools)
   *  instead of Claude Code. Never persisted — a reload is back on the subscription. */
  viaApi?: boolean;
  /** an API-fallback turn is in flight: a late `result` from the Claude Code turn it
   *  interrupted must not end it (Stop and the composer key off `running`) */
  apiRunning?: boolean;
}

// ---- planner: todos, calendar, the morning briefing --------------------------
export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly';
export interface Todo {
  id: number;
  text: string;
  done: number;
  due: string | null;
  priority: number; // 0 low · 1 normal · 2 high
  source: string;
  repeat: Repeat;
  done_at: number | null;
  /** a step belonging to a bigger todo */
  step_of: number | null;
  step_no: number | null;
  created_at: number;
  updated_at: number;
}
export interface CalEvent {
  id: number;
  title: string;
  start: string; // ISO local datetime
  end: string | null;
  all_day: number;
  notes: string | null;
  /** 'local' when typed here; otherwise the id of the subscribed feed */
  source: string;
  uid: string | null;
}
export interface CalendarFeed {
  id: string;
  label: string;
  events: number;
  at: number | null;
  ms: number | null;
  error: string | null;
  hint: string;
}
export type BriefTheme = string;
export type ArtColour = 'a' | 'b' | 'ink' | 'wash' | 'none';
/** The day's drawing, as data. See BriefArt for how it becomes SVG. */
export type ArtShape =
  | { t: 'circle'; cx: number; cy: number; r: number; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'ellipse'; cx: number; cy: number; rx: number; ry: number; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'line'; x1: number; y1: number; x2: number; y2: number; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'path'; d: string; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'polygon'; points: string; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number };
export interface BriefingItem {
  title: string;
  summary: string;
  why: string;
  url?: string;
  followUp?: boolean;
  /** a Phosphor icon name the model chose */
  icon?: string;
  /** one of the model's picks out of the collected news — shown first, in full */
  highlight?: boolean;
  source?: string;
  topic?: string;
  tags?: string[];
}
export interface QuestSpec {
  title: string;
  /** one sentence naming the todo or goal it moves */
  why?: string;
  icon?: string;
  minutes?: number;
  path?: string;
  steps?: { text: string; minutes?: number }[];
}
export interface Quest extends QuestSpec {
  /** the ones you can swap to when this one does not fit the day */
  alternatives?: QuestSpec[];
}
export interface Briefing {
  date: string;
  title: string;
  greeting: string;
  theme: BriefTheme;
  palette?: { hue: number; hue2: number; sat: number };
  mood?: string;
  art?: { motif: string; shapes: ArtShape[] };
  learn?: { title: string; body: string; url?: string; icon?: string; topic?: string };
  reflect?: { prompt: string; reply?: string };
  yesterday?: { note: string };
  /** starter prompts for the day's chat panel — a project idea, a fix, a next step */
  suggestions?: { title: string; prompt: string; icon?: string }[];
  headline?: string;
  quest?: Quest;
  tech: BriefingItem[];
  world: BriefingItem[];
  /** set when tech/world came from the news collector's file for this date */
  newsDate?: string;
  focus: { todoIds: number[]; todos: string[]; events: string[]; note?: string };
  nudge: string;
  followUp?: string;
}
export interface QuestRow {
  date: string;
  title: string;
  accepted_at: number | null;
  done_at: number | null;
}
export type Half = 'tech' | 'world';
export interface Topic {
  text: string;
  half: Half;
}
export type SectionName = 'quest' | 'yesterday' | 'focus' | 'learn' | 'tech' | 'world' | 'reflect' | 'progress';
export interface Badge {
  id: string;
  name: string;
  hint: string;
  icon: string;
  have: number;
  need: number;
  earned_at: number | null;
}
export interface Progress {
  xp: number;
  level: number;
  levelFloor: number;
  nextAt: number;
  todayXp: number;
  badges: Badge[];
}
export interface ReflectionRow {
  date: string;
  prompt: string;
  answer: string;
  updated_at: number;
}
export interface DayStats {
  date: string;
  done: string[];
  quest: QuestRow | null;
  reads: number;
  learned: boolean;
  reflection: ReflectionRow | null;
}
export interface BriefingPrefs {
  topics: Topic[];
  /** subjects the briefing must never build on — "I moved on from X" */
  avoidTopics: string[];
  about: string;
  goals: string;
  hour: number;
  timezone: string;
  tone: 'plain' | 'warm' | 'blunt' | 'playful';
  techCount: number;
  worldCount: number;
  autoOpen: boolean;
  preferredSources: string[];
  blockedSources: string[];
  quest: { enabled: boolean; maxMinutes: number; autoTodo: boolean };
  theme: { mode: 'daily' | 'fixed'; fixed: string };
  sections: SectionName[];
  sectionsKnown?: SectionName[];
  growth: { learn: boolean; reflect: boolean };
  model: string;
  effort: string;
  /** sent by the server so the UI never hard-codes the lists */
  themes?: string[];
  sectionNames?: SectionName[];
}
export interface BriefingState {
  date: string;
  status: 'scheduled' | 'generating' | 'regenerating' | 'ready' | 'failed';
  briefing: Briefing | null;
  error: string | null;
  generatedAt: number | null;
  startedAt: number | null;
  scheduledHour?: number;
  today?: string;
  read: string[];
  links: Record<string, string>;
  quest: QuestRow | null;
  streak: number;
  done30: number;
  reflection: ReflectionRow | null;
  reactions: Record<string, 1 | -1>;
  progress: Progress;
  yesterday: DayStats;
  /** standing instructions, newest first */
  notes: BriefingNote[];
  /** title slug → id in the reading list, for this day's items */
  saved: Record<string, number>;
  /** when the items came from the collector: the day and how much it gathered */
  news: { date: string; tech: number; world: number; enabled: boolean; hour: number } | null;
}
export interface BriefingNote {
  id: number;
  date: string;
  text: string;
  created_at: number;
}

// ---- the news collector and its archive ------------------------------------
export interface NewsItem {
  title: string;
  summary: string;
  why: string;
  url?: string;
  source?: string;
  topic?: string;
  tags?: string[];
  icon?: string;
  half: Half;
}
export interface NewsRun {
  date: string;
  status: 'running' | 'ready' | 'failed';
  started_at: number | null;
  finished_at: number | null;
  tech_count: number;
  world_count: number;
  error: string | null;
  /** JSON of LaneLog[] */
  log: string | null;
}
export interface NewsLaneLog {
  half: Half;
  topics: string[];
  want: number;
  got: number;
  kept: number;
  ms: number;
  error?: string;
}
/** GET /api/news/day/:date */
export interface NewsDay {
  date: string;
  exists: boolean;
  path: string;
  markdown: string | null;
  day: { date: string; generatedAt: number; tech: NewsItem[]; world: NewsItem[] } | null;
  run: NewsRun | null;
  running: boolean;
  read: string[];
  links: Record<string, string>;
  /** title slug → id in the reading list */
  saved: Record<string, number>;
}
/** One row of the reading list (GET /api/news/saved). */
export interface SavedNewsItem {
  id: number;
  date: string;
  item: string;
  title: string;
  url: string | null;
  source: string | null;
  half: Half;
  why: string | null;
  summary: string | null;
  icon: string | null;
  saved_at: number;
  /** 1 when a read mark exists for the story on its day */
  read: number;
}
export interface NewsArchiveEntry {
  date: string;
  tech: number;
  world: number;
  generatedAt: number | null;
  status: NewsRun['status'] | 'file';
  error: string | null;
}
export interface NewsStatus {
  today: string;
  run: NewsRun | null;
  running: boolean;
  nextRunAt: number | null;
  enabled: boolean;
  hour: number;
  dir: string;
}
export interface NewsPrefs {
  enabled: boolean;
  hour: number;
  techCount: number;
  worldCount: number;
  useBriefingTopics: boolean;
  topics: Topic[];
  instructions: string;
  model: string;
  effort: string;
  /** sent by the server: what a run would actually use, and the reset target */
  effectiveTopics?: Topic[];
  dir?: string;
  defaultInstructions?: string;
  maxItems?: number;
}
