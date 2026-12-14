import Foundation

/// Sample content for design review, seeded only when the app is launched with
/// `-cc-demo 1`. It exists so every screen can be looked at — on a device, at
/// Dynamic Type XXL, in Split View — without a server to hand. It is never
/// reachable from the UI and changes nothing about how the app talks to a server.
@MainActor
enum DemoData {
    static var isActive: Bool {
        ProcessInfo.processInfo.arguments.contains("-cc-demo") ||
        UserDefaults.standard.bool(forKey: "cc-demo")
    }

    static func seed(_ model: ConsoleModel) {
        ConsoleDefaults.serverHome = "/home/dev"
        model.phase = .ready
        model.host = "https://box.local:8443"
        // `-cc.host <url>` points demo mode at a real (or stubbed) server, so the
        // file viewers can be exercised against actual bytes.
        if let raw = UserDefaults.standard.string(forKey: "cc.host"), let url = URL(string: raw) {
            model.host = raw
            model.attachForDemo(url: url)
        }
        model.chatDefaults = ChatDefaults(model: "claude-opus-5-5", permissionMode: "bypassPermissions", effort: "high")
        model.fileRoots = ["/home/dev", "/tmp"]
        model.lastEventAt = Date()

        model.chats = [
            chat(id: "c1", title: "Fix the reconnect cursor drift", cwd: "/home/dev/src/console", status: "running", pinned: true, cost: 0.4182, ageMinutes: 0.6),
            chat(id: "c2", title: "Terminal key bar spec", cwd: "/home/dev/src/console", status: "idle", pinned: true, cost: 0.081, ageMinutes: 9),
            chat(id: "c3", title: "Migrate the file watcher", cwd: "/home/dev/work/watcher", status: "error", pinned: false, cost: 0.22, ageMinutes: 60),
            chat(id: "c4", title: nil, cwd: "/tmp/scratch", status: "closed", pinned: false, cost: 0.004, ageMinutes: 240),
            chat(id: "c5", title: "why does tmux drop the pane on…", cwd: "/home/dev/src/console", status: "idle", pinned: false, cost: 0.13, ageMinutes: 1500),
        ]
        model.hasMoreChats = true
        model.projects = [
            ProjectInfo(id: "p1", path: "/home/dev/src/console", sessionCount: 14, lastActivity: nil),
            ProjectInfo(id: "p2", path: "/tmp/scratch", sessionCount: 3, lastActivity: nil),
        ]
        model.loadedChats = true

        let session = ChatSession(chatId: "c1", cwd: "/home/dev/src/console", title: "Fix the reconnect cursor drift")
        session.sessionId = "7f3a9d2c-4411-4b0e-9a17-2f55c19b1c19"
        session.costUSD = 0.4182
        session.model = "opus"
        session.permMode = "acceptEdits"
        session.effort = "high"
        session.commands = [
            SlashCommand(name: "compact", description: "summarise and shrink the context", argumentHint: nil),
            SlashCommand(name: "clear", description: "start fresh, same directory", argumentHint: nil),
            SlashCommand(name: "cost", description: "spend for this session", argumentHint: nil),
        ]
        session.items = [
            .user(id: "u1", text: "the replay cursor skips events after a sleep — find out why", queued: false),
            .assistant(id: "a1", text: "The cursor is persisted per-connection rather than per-chat, so a new socket starts from zero and the dedupe filter drops everything it has already seen. Two files touch it: `~/src/console/server/ws.ts` and its test."),
            .tool(ToolCall(id: "t1", toolUseId: "t1", name: "Grep", input: ["pattern": "cursor"], target: "\"cursor\" · 7 matches", result: "7 matches across 2 files", isError: false, done: true, subCount: 0)),
            .tool(ToolCall(id: "t2", toolUseId: "t2", name: "Read", input: ["file_path": "/home/dev/src/console/server/ws.ts"], target: "~/src/console/server/ws.ts", result: "…", isError: false, done: true, subCount: 0)),
            .thinking(id: "th1", text: "the fake socket needs two connect cycles before the assertion means anything"),
            .assistant(id: "a2", text: "Fix is to key the cursor by chat id and store it alongside the persisted events. I'll change `ws.ts` and its test."),
            // A diagram, and one whose author hard-coded a fill for a white page
            // — the pair `MermaidDiagram` and the shell's repaint pass exist for.
            .assistant(id: "a3", text: """
            Here is the path a replayed event takes:

            ```mermaid
            flowchart TD
              A[Socket opens] --> B{cursor stored?}
              B -->|yes| C[Replay from cursor]
              B -->|no| D["Replay from 0<br/>duplicates dropped"]
              C --> E[Live stream]
              D --> E
              style D fill:#ffe0e0
              style C fill:#e0ffe0
            ```

            The right-hand branch is the bug.
            """),
            .tool(ToolCall(id: "t3", toolUseId: "t3", name: "Edit", input: ["file_path": "/home/dev/src/console/server/ws.ts", "old_string": "cursor = 0", "new_string": "cursor = store.cursorFor(chatId)"], target: "ws.ts · +18 −4", result: "@@ −214,4 +214,18 @@\n− let cursor = 0;\n+ let cursor = store.cursorFor(chatId);\n+ if (cursor === undefined) cursor = 0;\n  socket.on(\"close\", () => {", isError: false, done: true, subCount: 0)),
            .tool(ToolCall(id: "t4", toolUseId: "t4", name: "Task", input: ["description": "audit socket teardown"], target: "audit socket teardown", result: nil, isError: false, done: false, subCount: 3)),
            .tool(ToolCall(id: "t5", toolUseId: "t5", name: "Bash", input: ["command": "npm test -- ws.test.ts"], target: "npm test -- ws.test.ts", result: "1 failing\nresumes at cursor: expected 12, got 0", isError: true, done: true, subCount: 0)),
            .notice(id: "n1", text: "The session process ended — restarted it automatically. Keep chatting."),
            .turnFooter(id: "tf1", seconds: 41, cost: 0.0912),
        ]
        model.openSessions["c1"] = session

        let waiting = ChatSession(chatId: "c3", cwd: "/home/dev/work/watcher", title: "Migrate the file watcher")
        waiting.items = [
            .assistant(id: "wa1", text: "The old watcher directory has to go before the new one can register its roots."),
            .tool(ToolCall(id: "wt1", toolUseId: "wt1", name: "Read", input: ["file_path": "/home/dev/work/watcher/roots.ts"], target: "watcher/roots.ts", result: "…", isError: false, done: true, subCount: 0)),
        ]
        waiting.perms = [
            PermissionRequest(requestId: "p1", toolName: "Bash", title: "Run a shell command",
                              command: "rm -rf ~/work/watcher/legacy",
                              detail: "deletes 214 files · not recoverable",
                              cwd: "/home/dev/work/watcher",
                              suggestionRule: "Bash(rm -rf ~/work/watcher/*)",
                              arrivedAt: Date().addingTimeInterval(-12)),
            PermissionRequest(requestId: "p2", toolName: "Write", title: "Write a file",
                              command: "~/work/watcher/roots.json", detail: nil,
                              cwd: "/home/dev/work/watcher",
                              suggestionRule: "Write(~/work/watcher/*)",
                              arrivedAt: Date().addingTimeInterval(-4)),
            PermissionRequest(requestId: "p3", toolName: "Edit", title: "Edit a file",
                              command: "package.json", detail: nil,
                              cwd: "/home/dev/work/watcher",
                              suggestionRule: "Edit(~/work/watcher/*)",
                              arrivedAt: Date()),
        ]
        model.openSessions["c3"] = waiting

        model.terminal.sessions = [
            TerminalSession(id: "term1", mode: .main, title: "claude"),
            TerminalSession(id: "term2", mode: .shell, title: "zsh"),
        ]
        model.terminal.activeId = "term1"
        model.terminal.seed("term1", text: """
        \u{1B}[2J\u{1B}[H╭─ claude ─────────────────────────╮\r
        │ > run the ws tests               │\r
        ╰──────────────────────────────────╯\r
        \r
        ● Bash(npm test -- ws.test.ts)\r
          ⎿ 1 failing, 12 passed\r
        \r
        expected 12, got 0\r
        \r
        $ \r
        """)
        // A second session with its own, longer output: it is what proves each
        // session gets its own emulator (they used to share the first one), and it
        // is long enough to scroll, which is the other thing worth reviewing here.
        model.terminal.seed("term2", text: (1...80).map { line in
            "$ sed -n '\(line)p' server/src/ws.ts\r\n  line \(line) · pty broadcast, watcher re-arm, cursor replay\r\n"
        }.joined() + "$ \r\n")
        model.terminal.reattaching = false

        seedToday(model)

        // `-cc-screen <name>` lands directly on one screen, so a design review can
        // look at any of them without tapping through.
        if let index = ProcessInfo.processInfo.arguments.firstIndex(of: "-cc-screen"),
           index + 1 < ProcessInfo.processInfo.arguments.count {
            switch ProcessInfo.processInfo.arguments[index + 1] {
            case "chat": model.activeChatId = "c1"
            case "permission": model.activeChatId = "c3"
            case "terminal": model.tab = .terminal
            case "terminal2":
                model.tab = .terminal
                model.terminal.activeId = "term2"
            case "settings": model.tab = .settings
            case "today": model.tab = .today
            case "files":
                model.activeChatId = "c1"
                model.files.openFile("/home/dev/src/console/docs/DEVELOPMENT.md")
            case "newchat": model.showNewSession = true
            default: break
            }
        }
    }

    /// Enough of a briefing, todos and calendar to look at every panel on
    /// `TodayView` without a server — quests with steps, a habit mid-streak, a
    /// subscribed calendar event, both news halves, learn/reflect/progress.
    private static func seedToday(_ model: ConsoleModel) {
        let today = TodayModel.isoDate(offsetDays: 0)
        let now = Date().timeIntervalSince1970 * 1000
        model.today.todos = [
            Todo(id: 1, text: "Add retry logic to the acme-api client", done: 1, due: today, priority: 2, source: "briefing",
                 repeat_: .none, done_at: now - 3_600_000, parent_id: nil, step_of: nil, step_no: nil, created_at: now - 86_400_000, updated_at: now),
            Todo(id: 2, text: "Read the client's request wrapper", done: 1, due: today, priority: 2, source: "briefing",
                 repeat_: .none, done_at: now - 4_000_000, parent_id: nil, step_of: 1, step_no: 1, created_at: now, updated_at: now),
            Todo(id: 3, text: "Add exponential backoff with jitter", done: 1, due: today, priority: 2, source: "briefing",
                 repeat_: .none, done_at: now - 3_900_000, parent_id: nil, step_of: 1, step_no: 2, created_at: now, updated_at: now),
            Todo(id: 4, text: "Run the integration tests", done: 0, due: today, priority: 2, source: "briefing",
                 repeat_: .none, done_at: nil, parent_id: nil, step_of: 1, step_no: 3, created_at: now, updated_at: now),
            Todo(id: 5, text: "Read 20 minutes", done: 0, due: today, priority: 1, source: "briefing",
                 repeat_: .daily, done_at: nil, parent_id: nil, step_of: nil, step_no: nil, created_at: now - 5 * 86_400_000, updated_at: now),
            Todo(id: 6, text: "Ship weather-app v1.0", done: 0, due: nil, priority: 1, source: "user",
                 repeat_: .none, done_at: nil, parent_id: nil, step_of: nil, step_no: nil, created_at: now, updated_at: now),
        ]
        model.today.events = [
            CalEvent(id: 1, title: "weather-app release planning", start: today + "T19:00:00", end: today + "T20:30:00",
                     all_day: 0, notes: nil, source: "local", uid: nil, created_at: now, updated_at: now),
            CalEvent(id: 2, title: "Team standup", start: today + "T09:30:00", end: today + "T09:45:00",
                     all_day: 0, notes: nil, source: "ics:abc123", uid: "evt-1", created_at: now, updated_at: now),
        ]
        model.today.briefing = BriefingState(
            date: today, status: .ready,
            briefing: Briefing(
                date: today, title: "Wednesday, wired in", greeting: "Morning — a short list and a clear run at it.",
                theme: "forest", headline: "Clear skies, and the acme-api retry fix is one test run away.",
                quest: BriefingQuest(
                    title: "Add retry logic to the acme-api client",
                    why: "It is the last thing between the client and a green integration run.",
                    icon: "Wrench", minutes: 40, path: nil,
                    steps: [BriefingStep(text: "Read the request wrapper", minutes: 10), BriefingStep(text: "Add the backoff", minutes: 10)],
                    alternatives: [
                        BriefingQuestSpec(title: "Write the weather-app release notes",
                                          why: "Cheap to do at a desk, and it unblocks the v1.0 tag.",
                                          icon: "Megaphone", minutes: 25, path: nil,
                                          steps: [BriefingStep(text: "List every user-facing change", minutes: 10)]),
                    ]
                ),
                tech: [
                    BriefingItem(title: "TypeScript 7.0 ships with the native Go compiler", summary: "A 10x faster compiler, drop-in for most projects.",
                                 why: "Worth planning a migration window once your CI images pick it up.", url: "https://example.com/ts7",
                                 followUp: false, icon: "Code", highlight: true, source: "typescriptlang.org", topic: "typescript"),
                    BriefingItem(title: "Example runtime 26 enters long-term support", summary: "The even-numbered release moves to LTS with a stable permission model.",
                                 why: "Worth scheduling the acme-api runtime bump.", url: "https://example.com/runtime",
                                 followUp: false, icon: "Package", source: "example.org", topic: "web development"),
                ],
                world: [
                    BriefingItem(title: "Weather service warns of a strong storm along the coast", summary: "Warnings issued for three regions through the weekend.",
                                 why: "Worth checking before any weekend travel.", url: "https://example.com/storm",
                                 followUp: false, icon: "CloudRain", highlight: true, source: "example.org", topic: "weather"),
                ],
                focus: BriefingFocus(todoIds: [4], todos: [], events: ["19:00 weather-app release planning"], note: nil),
                nudge: "Finish the acme-api retry fix before tonight's release planning.",
                followUp: nil,
                learn: BriefingLearn(title: "Idempotency keys and safe retries", body: "A retry is only safe when repeating a request cannot do the work twice. An idempotency key lets the server recognise a repeat and return the first result.",
                                     url: "https://example.com/idempotency", icon: "Brain", topic: "API design"),
                reflect: BriefingReflect(prompt: "What's the one number you want weather-app's first month of usage to tell you?", reply: nil),
                yesterday: BriefingYesterday(note: "Yesterday was quiet — no todos closed, no quest set."),
                suggestions: [
                    BriefingSuggestion(title: "Write the retry test cases", prompt: "Help me write test cases for exponential backoff in the acme-api client, including the give-up path.", icon: "Code"),
                    BriefingSuggestion(title: "Unpack the runtime release", prompt: "Walk me through what changed in Example runtime 26 and whether acme-api needs any changes to move to it.", icon: "Package"),
                    BriefingSuggestion(title: "Draft weather-app release notes", prompt: "Help me draft release notes for weather-app v1.0 from the pull requests merged since the last tag.", icon: "Megaphone"),
                ],
                newsDate: today
            ),
            error: nil, generatedAt: now - 3_600_000, startedAt: now - 3_660_000, scheduledHour: 6, today: nil,
            read: [], links: [:],
            quest: QuestRow(date: today, title: "Add retry logic to the acme-api client", accepted_at: now - 7_200_000, done_at: now - 3_600_000),
            streak: 1, done30: 4, reflection: nil, reactions: [:],
            progress: Progress(xp: 115, level: 2, levelFloor: 100, nextAt: 400, todayXp: 65, badges: [
                Badge(id: "quest-taker", name: "Quest taker", hint: "Finish a quest", icon: "Target", have: 1, need: 1, earned_at: now),
                Badge(id: "step-by-step", name: "Step by step", hint: "Tick 25 quest steps", icon: "Compass", have: 4, need: 25, earned_at: nil),
            ]),
            yesterday: DayStats(date: TodayModel.isoDate(offsetDays: -1), done: [], quest: nil, reads: 0, learned: false, reflection: nil),
            notes: [
                BriefingNote(id: 1, date: TodayModel.isoDate(offsetDays: -3), text: "More on databases, fewer funding rounds.", created_at: now - 259_200_000),
            ],
            saved: [:],
            news: BriefingNewsSummary(date: today, tech: 18, world: 9, enabled: true, hour: 4)
        )
        model.today.loaded = true
        seedNews(model, today: today, now: now)
    }

    /// Enough of a collected day and a reading list to look at both modes of
    /// `NewsArchiveView` without a server.
    private static func seedNews(_ model: ConsoleModel, today: String, now: Double) {
        let yesterday = TodayModel.isoDate(offsetDays: -1)
        let tech = [
            NewsItem(title: "TypeScript 7.0 ships with the native Go compiler", summary: "A 10x faster compiler, drop-in for most projects.",
                     why: "Worth planning a migration window once your CI images pick it up.", url: "https://example.com/ts7",
                     source: "typescriptlang.org", topic: "typescript", tags: ["tooling"], icon: "Code", half: .tech),
            NewsItem(title: "Example runtime 26 enters long-term support", summary: "The even-numbered release moves to LTS with a stable permission model.",
                     why: "Worth scheduling the acme-api runtime bump.", url: "https://example.com/runtime",
                     source: "example.org", topic: "web development", tags: nil, icon: "Package", half: .tech),
            NewsItem(title: "SQLite 3.51 adds a native JSONB path operator", summary: "Faster document queries without an extension.",
                     why: "The console's own store would drop a helper or two.", url: "https://example.com/sqlite",
                     source: "sqlite.org", topic: "databases", tags: nil, icon: "Database", half: .tech),
        ]
        let world = [
            NewsItem(title: "Weather service warns of a strong storm along the coast", summary: "Warnings issued for three regions through the weekend.",
                     why: "Worth checking before any weekend travel.", url: "https://example.com/storm",
                     source: "example.org", topic: "weather", tags: nil, icon: "CloudRain", half: .world),
        ]
        model.news.status = NewsStatus(today: today, run: NewsRun(date: today, status: .ready, started_at: now - 46_800_000,
                                                                  finished_at: now - 46_500_000, tech_count: 18, world_count: 9,
                                                                  error: nil, log: nil),
                                       running: false, nextRunAt: nil, enabled: true, hour: 4, dir: "~/news")
        model.news.archive = [
            NewsArchiveEntry(date: today, tech: 18, world: 9, generatedAt: now - 46_500_000, status: .ready, error: nil),
            NewsArchiveEntry(date: yesterday, tech: 15, world: 8, generatedAt: now - 133_000_000, status: .ready, error: nil),
        ]
        model.news.day = NewsDay(date: today, exists: true, path: "~/news/\(today).md",
                                 markdown: "# \(today)\n\n## Tech\n\n- TypeScript 7.0 ships with the native Go compiler\n",
                                 day: NewsDayPayload(date: today, generatedAt: now - 46_500_000, tech: tech, world: world),
                                 run: model.news.status?.run, running: false,
                                 read: [itemKey("news", tech[2].title)], links: [:],
                                 saved: [itemSlug(tech[0].title): 1])
        model.news.saved = [
            SavedNewsItem(id: 1, date: today, item: itemSlug(tech[0].title), title: tech[0].title, url: tech[0].url,
                          source: tech[0].source, half: .tech, why: tech[0].why, summary: tech[0].summary,
                          icon: tech[0].icon, saved_at: now - 3_000_000, read: 0),
        ]
        model.news.savedLoaded = true
    }

    private static func chat(id: String, title: String?, cwd: String, status: String, pinned: Bool, cost: Double, ageMinutes: Double) -> StoredChat {
        StoredChat(
            chat_id: id, session_id: "s-\(id)", cwd: cwd, title: title, model: "opus",
            permission_mode: "bypassPermissions", effort: "high", status: status,
            pinned: pinned ? 1 : 0, auto_title: title == nil ? 1 : 0, cost_usd: cost, error: status == "error" ? "session ended" : nil,
            updated_at: Date().addingTimeInterval(-ageMinutes * 60).timeIntervalSince1970 * 1000,
            archived: 0, transcript: id == "c5" ? "missing" : "present"
        )
    }
}
