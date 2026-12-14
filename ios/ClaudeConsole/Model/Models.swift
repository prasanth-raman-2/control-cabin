import Foundation

// MARK: - Server contracts
//
// These mirror the console server exactly — see docs/DEVELOPMENT.md in the repo.
// Where a field is optional here it is because an older server may omit it.

/// GET /api/status
struct ServerStatus: Decodable {
    let ok: Bool
    let home: String
    let appVersion: String?
    let claudeVersion: String?
    let novncUrl: String?
    let desktopUrl: String?
    let fileRoots: [String]?
    let chatDefaults: ChatDefaults?
}

/// What a brand-new chat starts with, from the server's config.ini.
struct ChatDefaults: Codable, Equatable {
    var model: String
    var permissionMode: String
    var effort: String

    static let placeholder = ChatDefaults(model: "", permissionMode: "default", effort: "")
}

/// One row of GET /api/chats.
struct StoredChat: Decodable, Identifiable, Equatable {
    let chat_id: String
    let session_id: String?
    let cwd: String
    let title: String?
    let model: String?
    let permission_mode: String?
    let effort: String?
    let status: String
    let pinned: Int?
    let auto_title: Int?
    let cost_usd: Double
    let error: String?
    let updated_at: Double
    /// Both arrive with newer servers only; an older one simply never sets them.
    var archived: Int? = nil
    /// 'present' | 'missing' | nil — whether the Claude Code transcript behind
    /// `session_id` is still on disk. The CLI deletes old ones; the console's own
    /// event store keeps the conversation either way.
    var transcript: String? = nil

    var id: String { chat_id }
    var isPinned: Bool { (pinned ?? 0) != 0 }
    var isArchived: Bool { (archived ?? 0) != 0 }
    /// The next message continues in a fresh session, from the stored history.
    var historyOnly: Bool { transcript == "missing" }

    var runState: RunState {
        switch status {
        case "running": return .running
        case "error": return .errored
        case "closed": return .closed
        default: return .idle
        }
    }
}

/// GET /api/projects
struct ProjectInfo: Decodable, Identifiable, Equatable {
    let id: String
    let path: String?
    let sessionCount: Int
    let lastActivity: String?
}

/// GET /api/projects/:id/sessions
struct SessionSummary: Decodable, Identifiable, Equatable {
    let id: String
    let projectId: String
    let title: String?
    let lastPrompt: String?
    let mtime: String
    let sizeBytes: Int
}

struct ChatSearchResponse: Decodable {
    struct Progress: Decodable {
        let done: Int
        let total: Int
    }
    let indexing: Bool
    let progress: Progress
    let hits: [ChatSearchHit]
}

struct ChatSearchHit: Decodable, Identifiable {
    let projectId: String
    let sessionId: String
    let cwd: String?
    let title: String?
    let lastPrompt: String?
    let mtime: String
    let role: String
    let snippet: String
    let matchText: String
    /// Set when the hit is a console chat (possibly one whose transcript is gone,
    /// in which case `projectId` and `sessionId` may be empty).
    var chatId: String? = nil

    var id: String { chatId.map { "chat/\($0)" } ?? "\(projectId)/\(sessionId)" }
}

/// GET /api/fs/dirs
struct DirListing: Decodable {
    let path: String
    let parent: String?
    let roots: [String]?
    let dirs: [String]
}

/// GET /api/file
struct FileViewPayload: Decodable {
    let path: String
    let kind: String
    let size: Int
    let mtimeMs: Double
    let content: String?
    let truncated: Bool
    let entries: [DirEntry]?
}

struct DirEntry: Decodable, Identifiable, Equatable {
    let name: String
    let dir: Bool
    let size: Int
    let mtimeMs: Double
    var id: String { name }
}

struct ModelOption: Decodable, Identifiable, Equatable {
    let value: String
    let displayName: String
    let description: String?
    var id: String { value }
}

struct SlashCommand: Decodable, Identifiable, Equatable {
    let name: String
    let description: String
    let argumentHint: String?
    var id: String { name }
}

/// POST /api/upload
struct UploadedFile: Decodable, Identifiable, Equatable {
    let path: String
    let name: String
    let size: Int
    var id: String { path }
}

// MARK: - Transcript

/// One rendered item in a transcript. The SDK emits one event per content block,
/// all sharing a message id — items are keyed by "<messageId>:<blockIndex>" so a
/// re-delivered block never duplicates (the `blockSeen` rule from the web store).
enum ChatItem: Identifiable, Equatable {
    case user(id: String, text: String, queued: Bool)
    case assistant(id: String, text: String)
    case thinking(id: String, text: String)
    case tool(ToolCall)
    case notice(id: String, text: String)
    case harness(id: String, text: String)
    case turnFooter(id: String, seconds: Double, cost: Double)

    var id: String {
        switch self {
        case .user(let id, _, _), .assistant(let id, _), .thinking(let id, _),
             .notice(let id, _), .harness(let id, _), .turnFooter(let id, _, _):
            return id
        case .tool(let call): return call.id
        }
    }
}

struct ToolCall: Identifiable, Equatable {
    let id: String
    let toolUseId: String
    var name: String
    var input: [String: String]
    var target: String
    var result: String?
    var isError: Bool
    var done: Bool
    /// Nested subagent events observed under this call (Task fan-out).
    var subCount: Int

    var state: RunState {
        if isError { return .errored }
        return done ? .idle : .running
    }

    /// The one-line summary a collapsed card shows.
    var summary: String {
        if !target.isEmpty { return target }
        if subCount > 0 { return "\(subCount) subagents" }
        return done ? "done" : "running"
    }
}

/// A blocking permission request. The agent is idle until this is answered.
struct PermissionRequest: Identifiable, Equatable {
    let requestId: String
    let toolName: String
    let title: String
    let command: String
    let detail: String?
    var cwd: String?
    /// The rule "Allow always" will persist, named verbatim by the server.
    let suggestionRule: String?
    let arrivedAt: Date
    /// The tool's full input, pretty-printed — what "allow" actually permits.
    var argumentsPreview: String?
    /// Set only for AskUserQuestion: the agent is asking *you* something, and this
    /// is not a permission to grant but a form to fill in.
    var questions: [AskQuestion] = []
    var id: String { requestId }
}

/// One question from `AskUserQuestion`. The CLI raises that tool as a permission
/// request even under bypassPermissions, and the chosen options ride back on the
/// tool input as `answers`, keyed by the question text.
struct AskQuestion: Equatable, Identifiable {
    let question: String
    let header: String
    let multiSelect: Bool
    let options: [AskOption]
    var id: String { question }

    static func list(from input: [String: Any]) -> [AskQuestion] {
        (input["questions"] as? [[String: Any]] ?? []).compactMap { raw in
            guard let question = raw["question"] as? String else { return nil }
            let options = (raw["options"] as? [[String: Any]] ?? []).compactMap { o -> AskOption? in
                guard let label = o["label"] as? String else { return nil }
                return AskOption(label: label,
                                 detail: o["description"] as? String ?? "",
                                 preview: o["preview"] as? String)
            }
            guard !options.isEmpty else { return nil }
            return AskQuestion(question: question,
                               header: raw["header"] as? String ?? "",
                               multiSelect: raw["multiSelect"] as? Bool ?? false,
                               options: options)
        }
    }
}

struct AskOption: Equatable, Identifiable {
    let label: String
    let detail: String
    let preview: String?
    var id: String { label }
}

// MARK: - Terminal

enum PtyMode: String {
    case main            // the permanent tmux `claude` session
    case claude
    case claudeResume = "claude-resume"
    case shell

    var label: String {
        switch self {
        case .main: return "claude"
        case .claude: return "claude"
        case .claudeResume: return "claude"
        case .shell: return "zsh"
        }
    }

    /// Only the tmux session survives a lost socket; a plain PTY dies with it.
    var survivesDisconnect: Bool { self == .main }
}

struct TerminalSession: Identifiable, Equatable {
    let id: String
    let mode: PtyMode
    var title: String
    /// Geometry the pty has been told about — set from what the emulator measures.
    var cols: Int = 0
    var rows: Int = 0
    var receivedBytes: Int = 0
    var alive: Bool = true
    var exitCode: Int?
    /// What this session was opened with, so re-attaching after a dropped socket
    /// reproduces it rather than starting a bare shell in $HOME.
    var cwd: String?
    var resume: String?
}

// MARK: - Config & settings

struct ConfigScope: Identifiable, Equatable {
    let id: String
    let title: String
    let path: String
    var detail: String
    var dirty: Bool
}

/// GET /api/settings/services → `{ unit, active }` (settings.ts). The previous
/// shape here never decoded, so the Services section was permanently empty and
/// the Restart affordance unreachable.
struct ServiceInfo: Decodable, Identifiable, Equatable {
    let unit: String
    let active: Bool
    var id: String { unit }
    var healthy: Bool { active }
}

struct EnvKeyInfo: Decodable, Identifiable, Equatable {
    let key: String
    let masked: String?
    var id: String { key }
}

// MARK: - Notifications

enum NotificationClass: String, CaseIterable, Identifiable {
    case permission, turnFinished, stalled, chatErrored, serviceDown
    var id: String { rawValue }

    var group: String {
        switch self {
        case .permission: return "Blocking"
        case .turnFinished, .stalled: return "Progress"
        case .chatErrored, .serviceDown: return "Ambient"
        }
    }

    var title: String {
        switch self {
        case .permission: return "Permission requested"
        case .turnFinished: return "Turn finished"
        case .stalled: return "Stalled for 3 minutes"
        case .chatErrored: return "Chat errored"
        case .serviceDown: return "Service down"
        }
    }

    var blurb: String {
        switch self {
        case .permission: return "Interrupts, with actions. The agent is idle until answered."
        case .turnFinished: return "Silent banner."
        case .stalled: return "Usually a usage limit."
        case .chatErrored: return "Delivered quietly."
        case .serviceDown: return "Delivered quietly. No sound, no badge."
        }
    }
}

// MARK: - Today: briefing, todos, calendar
//
// Mirrors server/src/planner.ts + briefing.ts exactly (same source the web
// console's TodayView reads). Todo/CalEvent use snake_case Swift property
// names, matching `StoredChat` above, because those rows come straight off
// SQLite; Briefing and everything under it is hand-built JSON on the server
// and already camelCase, so no CodingKeys are needed either way.

enum Repeat: String, Codable, CaseIterable {
    case none, daily, weekdays, weekly
    var label: String {
        switch self {
        case .none: return "Does not repeat"
        case .daily: return "Every day"
        case .weekdays: return "Weekdays"
        case .weekly: return "Every week"
        }
    }
}

/// GET /api/todos, and the row shape every todo mutation returns.
struct Todo: Codable, Identifiable, Equatable {
    let id: Int
    var text: String
    var done: Int
    var due: String?
    var priority: Int
    var source: String
    var repeat_: Repeat
    var done_at: Double?
    var parent_id: Int?
    var step_of: Int?
    var step_no: Int?
    var created_at: Double
    var updated_at: Double

    enum CodingKeys: String, CodingKey {
        case id, text, done, due, priority, source
        case repeat_ = "repeat"
        case done_at, parent_id, step_of, step_no, created_at, updated_at
    }

    var isDone: Bool { done != 0 }
    var isStep: Bool { step_of != nil }
    var isRepeating: Bool { repeat_ != .none }
}

/// GET /api/events, and the row shape every event mutation returns.
struct CalEvent: Codable, Identifiable, Equatable {
    let id: Int
    var title: String
    var start: String
    var end: String?
    var all_day: Int
    var notes: String?
    var source: String
    var uid: String?
    var created_at: Double
    var updated_at: Double

    var isAllDay: Bool { all_day != 0 }
    /// Anything not typed locally mirrors a subscribed feed — read-only here,
    /// same rule the server enforces (409 on edit/delete).
    var isSubscribed: Bool { source != "local" }
}

struct BriefingItem: Codable, Equatable {
    let title: String
    let summary: String
    let why: String
    var url: String?
    var followUp: Bool?
    var icon: String?
    /// One of the model's picks out of what the collector gathered — shown
    /// first and in full, the same rank the web console gives it.
    var highlight: Bool?
    var source: String?
    /// The collector lane this came out of, when it came from the collector.
    var topic: String?
    var tags: [String]?
}

/// One quest the model offered. The one being shown carries `alternatives`;
/// the ones inside that list do not (they are `QuestSpec` on the server).
struct BriefingQuestSpec: Codable, Equatable {
    let title: String
    /// One sentence naming the todo or goal this moves — the model's argument
    /// for why today is the day.
    var why: String?
    var icon: String?
    var minutes: Double?
    var path: String?
    var steps: [BriefingStep]?
}

struct BriefingQuest: Codable, Equatable {
    let title: String
    var why: String?
    var icon: String?
    var minutes: Double?
    var path: String?
    var steps: [BriefingStep]?
    /// What to swap to when today's does not fit the day. Swapping is refused
    /// once the quest is started — see `POST /api/briefing/quest/swap`.
    var alternatives: [BriefingQuestSpec]?
}
struct BriefingStep: Codable, Equatable {
    let text: String
    var minutes: Double?
}
struct BriefingFocus: Codable, Equatable {
    var todoIds: [Int]
    var todos: [String]
    var events: [String]
    var note: String?
}
struct BriefingLearn: Codable, Equatable {
    let title: String
    let body: String
    var url: String?
    var icon: String?
    var topic: String?
}
struct BriefingReflect: Codable, Equatable {
    let prompt: String
    var reply: String?
}
struct BriefingYesterday: Codable, Equatable {
    let note: String
}

struct Briefing: Codable, Equatable {
    let date: String
    let title: String
    let greeting: String
    /// A theme name from the server's fixed list — the model never sends a
    /// colour. iOS renders the named themes only; the web's model-made
    /// palette (`palette`/`mood`/`art`) has no field here at all — Codable
    /// silently drops unknown JSON keys, so those bytes just never arrive as
    /// Swift values, rather than being decoded and unused.
    let theme: String
    var headline: String?
    var quest: BriefingQuest?
    let tech: [BriefingItem]
    let world: [BriefingItem]
    let focus: BriefingFocus
    let nudge: String
    var followUp: String?
    var learn: BriefingLearn?
    var reflect: BriefingReflect?
    var yesterday: BriefingYesterday?
    /// Starter prompts for the chat panel — a project idea, a fix, a next
    /// step, each grounded in something real that day.
    var suggestions: [BriefingSuggestion]?
    /// Set when `tech`/`world` were curated out of the news collector's file
    /// for that date rather than searched for by the briefing itself.
    var newsDate: String?
}

struct BriefingSuggestion: Codable, Equatable {
    let title: String
    let prompt: String
    var icon: String?
}

struct QuestRow: Codable, Equatable {
    let date: String
    let title: String
    var accepted_at: Double?
    var done_at: Double?
}

struct ReflectionRow: Codable, Equatable {
    let date: String
    let prompt: String
    let answer: String
    let updated_at: Double
}

struct DayStats: Codable, Equatable {
    let date: String
    let done: [String]
    var quest: QuestRow?
    let reads: Int
    let learned: Bool
    var reflection: ReflectionRow?
}

struct Badge: Codable, Identifiable, Equatable {
    let id: String
    let name: String
    let hint: String
    let icon: String
    let have: Int
    let need: Int
    var earned_at: Double?
    var earned: Bool { earned_at != nil }
}

struct Progress: Codable, Equatable {
    let xp: Int
    let level: Int
    let levelFloor: Int
    let nextAt: Int
    let todayXp: Int
    let badges: [Badge]
}

/// GET /api/briefing/today, and what /regenerate answers with immediately
/// (the run itself continues in the background — see `BriefingStatus`).
struct BriefingState: Codable, Equatable {
    let date: String
    let status: BriefingStatus
    var briefing: Briefing?
    var error: String?
    var generatedAt: Double?
    var startedAt: Double?
    var scheduledHour: Int?
    var today: String?
    var read: [String]
    var links: [String: String]
    var quest: QuestRow?
    // `var`, not `let`: setQuest()/saveReflection() apply these straight from
    // their own response so the streak/badges shown don't go stale until the
    // next full reload — see TodayModel.
    var streak: Int
    var done30: Int
    var reflection: ReflectionRow?
    var reactions: [String: Int]
    var progress: Progress
    let yesterday: DayStats
    /// Standing instructions, newest first — "Tell the briefing". Read by
    /// every briefing prompt and by nothing else; a chat never reaches it.
    var notes: [BriefingNote]
    /// Title slug → reading-list id, for this day's items.
    var saved: [String: Int]
    /// Present when the collector, not the briefing, gathered the day's items.
    var news: BriefingNewsSummary?
}

enum BriefingStatus: String, Codable {
    case scheduled, generating, regenerating, ready, failed
}

/// One standing instruction (`POST/DELETE /api/briefing/notes`).
struct BriefingNote: Codable, Identifiable, Equatable {
    let id: Int
    let date: String
    let text: String
    let created_at: Double
}

/// What the collector had ready for the briefing to curate from.
struct BriefingNewsSummary: Codable, Equatable {
    let date: String
    let tech: Int
    let world: Int
    let enabled: Bool
    let hour: Int
}

// MARK: - The news collector and its archive (server/src/news.ts)

enum Half: String, Codable, CaseIterable, Identifiable {
    case tech, world
    var id: String { rawValue }
    var label: String { self == .tech ? "Tech" : "World" }
}

/// One story in a collected day. Same shape as `BriefingItem` plus the half it
/// was gathered for — the briefing splits them into two lists, the archive
/// keeps them in one.
struct NewsItem: Codable, Equatable {
    let title: String
    let summary: String
    let why: String
    var url: String?
    var source: String?
    var topic: String?
    var tags: [String]?
    var icon: String?
    let half: Half
}

struct NewsRun: Codable, Equatable {
    let date: String
    let status: NewsRunStatus
    var started_at: Double?
    var finished_at: Double?
    let tech_count: Int
    let world_count: Int
    var error: String?
    /// JSON of the per-lane log; shown verbatim, never parsed here.
    var log: String?
}

enum NewsRunStatus: String, Codable {
    case running, ready, failed
    /// The archive also reports days that exist only as a hand-made file.
    case file
}

/// GET /api/news/day/:date
struct NewsDay: Codable, Equatable {
    let date: String
    let exists: Bool
    let path: String
    var markdown: String?
    var day: NewsDayPayload?
    var run: NewsRun?
    let running: Bool
    var read: [String]
    var links: [String: String]
    var saved: [String: Int]
}

struct NewsDayPayload: Codable, Equatable {
    let date: String
    let generatedAt: Double
    let tech: [NewsItem]
    let world: [NewsItem]
}

/// One row of the reading list (GET /api/news/saved).
struct SavedNewsItem: Codable, Identifiable, Equatable {
    let id: Int
    let date: String
    /// the title slug — the same one `tech:`/`world:`/`news:` keys share
    let item: String
    let title: String
    var url: String?
    var source: String?
    let half: Half
    var why: String?
    var summary: String?
    var icon: String?
    let saved_at: Double
    /// 1 when a read mark exists for the story on its own day
    let read: Int
    var isRead: Bool { read != 0 }
}

struct NewsArchiveEntry: Codable, Identifiable, Equatable {
    let date: String
    let tech: Int
    let world: Int
    var generatedAt: Double?
    let status: NewsRunStatus
    var error: String?
    var id: String { date }
    var total: Int { tech + world }
}

struct NewsStatus: Codable, Equatable {
    let today: String
    var run: NewsRun?
    let running: Bool
    var nextRunAt: Double?
    let enabled: Bool
    let hour: Int
    let dir: String
}
