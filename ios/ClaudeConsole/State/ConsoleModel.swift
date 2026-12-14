import Combine
import Foundation
import SwiftUI

enum AppPhase: Equatable {
    case connect          // S1 — no server yet
    case unlock           // S2 — token in the keychain, waiting for Face ID
    case ready            // the app proper
}

enum Tab: String, CaseIterable, Identifiable {
    /// The web console's five surfaces, in the same order. The design drew
    /// three tabs and put the browser away, but the stream is a real surface —
    /// you cannot watch what the agent is doing in it from anywhere else.
    case chats, today, terminal, browser, settings
    var id: String { rawValue }
    var title: String {
        switch self {
        case .today: return "Today"
        default: return rawValue.capitalized
        }
    }
    var icon: String {
        switch self {
        case .chats: return "bubble.left.and.bubble.right"
        case .today: return "sun.horizon"
        case .terminal: return "terminal"
        case .browser: return "globe"
        case .settings: return "gearshape"
        }
    }
}

/// Everything the app knows about one server: the connection, the chat list, the
/// live sessions, the terminal, and the routing state the two layouts share.
@MainActor
final class ConsoleModel: ObservableObject {
    // Connection
    @Published var phase: AppPhase = .connect
    @Published var host: String = UserDefaults.standard.string(forKey: "cc.host")
        ?? ConsoleDefaults.defaultServerAddress
    @Published var connectionState: WebSocketClient.State = .idle
    @Published var connectError: String?
    @Published var connecting = false
    @Published var lastEventAt: Date?
    /// Reachability of the typed address, checked before any password is sent —
    /// this is what lets the two failures read differently (design board 1d/1e).
    @Published var reachability: Reachability = .unknown

    enum Reachability: Equatable {
        case unknown
        case checking
        case ok(ms: Int, secure: Bool)
        case failed(String)
    }

    // Server facts
    @Published var status: ServerStatus?
    @Published var chatDefaults: ChatDefaults = .placeholder
    @Published var fileRoots: [String] = []

    // Content
    @Published var chats: [StoredChat] = []
    /// The list is paged: `chatLimit` rows are shown, and one more is asked for
    /// so "Show more" only appears when there is more to show.
    @Published var hasMoreChats = false
    @Published var loadingMoreChats = false
    @Published var archivedChats: [StoredChat] = []
    @Published var loadedArchived = false
    private var chatLimit = ConsoleModel.chatPage
    static let chatPage = 50
    @Published var projects: [ProjectInfo] = []
    @Published var loadedChats = false
    @Published var sessions: [String: [SessionSummary]] = [:]

    // Routing
    /// Bumped when the server reports ~/.claude changed under us.
    @Published var configVersion = 0
    @Published var tab: Tab = .chats
    @Published var activeChatId: String?
    @Published var openSessions: [String: ChatSession] = [:]
    /// Insertion order of `openSessions`. Swift dictionaries re-seed their hash per
    /// process, so `keys.first` would pick a different chat on every launch.
    @Published var openOrder: [String] = []
    @Published var inspector: InspectorSlot = .none
    @Published var showNewSession = false
    @Published var showShortcuts = false
    @Published var showCommandPalette = false

    // Sub-models.
    //
    // These are `let`, not `@Published`: marking a nested ObservableObject
    // @Published republishes only when the *reference* changes, never when the
    // object's own @Published properties do. A view observing ConsoleModel
    // therefore missed `files.presented = true` entirely and only re-rendered
    // when something else on ConsoleModel published — which is how the file
    // sheet ended up appearing on whichever tab you switched to next. Their
    // change notifications are forwarded explicitly below instead.
    let terminal = TerminalModel()
    let files = FilePanelModel()
    let today = TodayModel()
    let news = NewsModel()

    private var childUpdates = Set<AnyCancellable>()

    private(set) var api = APIClient(baseURL: URL(string: "http://127.0.0.1:8877")!)
    private let ws = WebSocketClient()

    /// The inspector is one slot: the file sheet or session settings, never both.
    enum InspectorSlot: Equatable {
        case none
        case file
        case session
    }

    var activeSession: ChatSession? {
        guard let activeChatId else { return nil }
        return openSessions[activeChatId]
    }

    /// Job 1, answered without opening anything: how many turns are in flight.
    var runningCount: Int {
        openSessions.values.filter(\.running).count + chats.filter { $0.status == "running" }.count
    }

    var pendingPermissionCount: Int {
        openSessions.values.reduce(0) { $0 + $1.perms.count }
    }

    init() {
        // Forward the sub-models' changes so anything observing ConsoleModel sees
        // them on the same runloop they happen, not on the next unrelated update.
        // Only `files` is forwarded. `terminal` deliberately is not: it publishes on
        // every arriving byte, and forwarding that repainted the chat list, the
        // status bar and the file panel for each frame of terminal output. Views
        // that need it observe it directly with @ObservedObject.
        files.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &childUpdates)
        ws.onMessage = { [weak self] message in self?.dispatch(message) }
        ws.onState = { [weak self] state in
            guard let self else { return }
            self.connectionState = state
            if case .open = state { self.onSocketOpen() }
            // The socket is the first thing to learn the session died, because it
            // is the only thing reconnecting. Recover silently if we can, and only
            // fall back to the login screen when we genuinely cannot.
            if case .failed(let reason) = state, reason == "unauthorized", self.phase == .ready {
                Task { await self.recoverSession() }
            }
        }
        terminal.send = { [weak self] message in self?.ws.send(message) }
        files.api = { [weak self] in self?.api }
        today.api = { [weak self] in self?.api }
        news.api = { [weak self] in self?.api }
        files.serverHome = nil
        files.watch = { [weak self] path, on in
            self?.ws.send(["type": on ? "file.watch" : "file.unwatch", "path": path])
        }
        if !host.isEmpty, Keychain.read(account: host) != nil { phase = .unlock }
    }

    // MARK: - Connect / unlock

    func normalizedURL(from text: String) -> URL? {
        var value = text.trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty else { return nil }
        if !value.contains("://") { value = "http://" + value }
        return URL(string: value)
    }

    /// GET /api/me is unauthenticated and answers `{authed:false}` — the cheapest
    /// honest proof that the host is up, routable, and speaking our protocol.
    func probe(address: String) async {
        guard let url = normalizedURL(from: address) else {
            reachability = .failed("That is not a URL.")
            return
        }
        reachability = .checking
        let probe = APIClient(baseURL: url)
        let started = Date()
        do {
            _ = try await probe.me()
            let ms = Int(Date().timeIntervalSince(started) * 1000)
            reachability = .ok(ms: ms, secure: url.scheme == "https")
        } catch {
            reachability = .failed((error as? APIError)?.errorDescription ?? error.localizedDescription)
        }
    }

    func connect(address: String, password: String) async {
        guard let url = normalizedURL(from: address) else {
            connectError = APIError.badURL.errorDescription
            return
        }
        connecting = true
        connectError = nil
        api = APIClient(baseURL: url)
        do {
            try await api.login(password: password)
            if let host = url.host { TrustStore.shared.trust(host: host) }
            if let cookie = api.sessionCookie() {
                Keychain.save(cookie.value, account: url.absoluteString)
            }
            // Kept so the app can renew its own session rather than sending you
            // back here every time the server forgets the token.
            Keychain.save(password, account: Self.passwordAccount(url.absoluteString))
            self.host = url.absoluteString
            UserDefaults.standard.set(host, forKey: "cc.host")
            await enter()
        } catch {
            connectError = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
        connecting = false
    }

    /// Where the password lives, beside the token it can replace.
    private static func passwordAccount(_ host: String) -> String { host + "#password" }

    /// Whether this device can sign itself back in without asking.
    var canStaySignedIn: Bool { Keychain.read(account: Self.passwordAccount(host)) != nil }

    private var reauthenticating = false
    private var lastReauthFailure: Date?
    /// `recoverSession` refreshes, and a refresh can decide to recover. Without
    /// this the two would call each other for as long as the server kept saying no.
    private var recovering = false
    private var recoveryAttempts = 0

    /// Signing in once should mean signed in.
    ///
    /// The server's token can stop being valid at any time — a redeploy, a lost
    /// web-sessions.json, a logout from the desktop — and there is no refresh
    /// token to fall back on. So the password is kept in the keychain next to the
    /// token (device-only, after-first-unlock) and used to get a new one. Only if
    /// that fails is the session really over.
    @discardableResult
    private func reauthenticate() async -> Bool {
        guard !reauthenticating else { return false }
        // A wrong stored password must not turn into a login storm.
        if let last = lastReauthFailure, Date().timeIntervalSince(last) < 30 { return false }
        guard let password = Keychain.read(account: Self.passwordAccount(host)) else { return false }
        reauthenticating = true
        defer { reauthenticating = false }
        do {
            try await api.login(password: password)
            if let cookie = api.sessionCookie() { Keychain.save(cookie.value, account: host) }
            lastReauthFailure = nil
            return true
        } catch {
            lastReauthFailure = Date()
            return false
        }
    }

    /// The server refused this session. Get a new one and carry on, or say so.
    private func recoverSession() async {
        guard phase == .ready, !recovering else { return }
        // Only a session that exists can expire. Demo mode attaches without
        // logging in, so `me()` is honestly false there and this would have
        // "expired" a session that was never created.
        guard Keychain.read(account: host) != nil || canStaySignedIn else { return }
        recovering = true
        defer { recovering = false }
        // If a fresh token is refused too, the problem is not the token — stop
        // rather than trade logins with the server for ever.
        guard recoveryAttempts < 2 else {
            signOut()
            connectError = "The server keeps refusing this session — sign in again."
            return
        }
        recoveryAttempts += 1
        if await reauthenticate(), let url = URL(string: host) {
            connectError = nil
            ws.connect(baseURL: url)
            await refreshAll()
            return
        }
        signOut()
        connectError = "That session expired — sign in again."
    }

    /// Returning launch: the token is already in the keychain, so nothing is retyped.
    private var unlocking = false

    func unlock() async {
        // Two callers race at launch (the app's task and UnlockView's); each would
        // open its own socket, and the server broadcasts to both.
        guard !unlocking else { return }
        unlocking = true
        defer { unlocking = false }
        guard let url = URL(string: host), let token = Keychain.read(account: host) else {
            phase = .connect
            return
        }
        api = APIClient(baseURL: url)
        api.restore(cookieValue: token)
        do {
            if try await api.me() == false {
                // The stored token is no longer valid. If the password is here too,
                // this is recoverable without troubling the user at all.
                guard await reauthenticate() else {
                    Keychain.delete(account: host)
                    phase = .connect
                    connectError = canStaySignedIn ? "That password was refused — the server's password may have changed." : nil
                    return
                }
            }
            await enter()
        } catch {
            connectError = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }

    func signOut() {
        // Without this the token stays valid in the server's web-sessions.json for
        // ever — "sign out" would only mean "forget it on this device". Naming the
        // token matters: an unscoped logout shares HTTPCookieStorage, so one fired
        // and forgotten here could land after the next sign-in and clear the cookie
        // it had just been given.
        if let token = Keychain.read(account: host) {
            Task { [api] in try? await api.logout(token: token) }
        }
        Keychain.delete(account: Self.passwordAccount(host))
        Keychain.delete(account: host)
        ws.disconnect()
        openSessions.removeAll()
        chats = []
        phase = .connect
    }

    private func enter() async {
        phase = .ready
        guard let url = URL(string: host) else { return }
        ws.connect(baseURL: url)
        await refreshAll()
        // Asked only once the app is usable, and never awaited on the way in: this
        // puts up a system dialog and waits for a human to answer it. Awaiting it
        // here meant the socket was not opened and nothing was loaded until that
        // prompt was tapped — on a fresh install, signing in appeared to do nothing.
        Task { await Notifications.shared.requestAuthorizationIfNeeded() }
    }

    func refreshAll() async {
        async let statusTask = try? api.status()
        async let chatsTask = try? api.chats(limit: chatLimit + 1)
        async let projectsTask = try? api.projects()
        // An expired token 401s everything — except /api/me, which is deliberately
        // exempt from the auth hook (auth.ts) and answers 200 `{authed:false}`.
        // Guarding on the call *throwing* therefore caught nothing: the answer was
        // a plain `false` that this discarded, and the app sat in .ready retrying a
        // socket the server was refusing. The value is the signal, not the error.
        do {
            if try await api.me() == false {
                await recoverSession()
                return
            }
            recoveryAttempts = 0
        } catch APIError.unauthorized {
            await recoverSession()
            return
        } catch {
            // a transport failure is the socket's problem to report, not this one
        }
        if let status = await statusTask {
            self.status = status
            ConsoleDefaults.serverHome = status.home
            files.serverHome = status.home
            fileRoots = status.fileRoots ?? [status.home]
            if let defaults = status.chatDefaults { chatDefaults = defaults }
        }
        if let rows = await chatsTask {
            // an older server neither filters archived rows nor honours the limit
            let visible = rows.filter { !$0.isArchived }
            hasMoreChats = rows.count > chatLimit
            chats = Array(visible.prefix(chatLimit))
        }
        if let projects = await projectsTask { self.projects = projects }
        loadedChats = true
    }

    /// The next page of the chat list. Re-reads from the top with a larger limit:
    /// rows move as chats are used, so stitching pages by offset duplicates some
    /// and skips others.
    func loadMoreChats() async {
        guard hasMoreChats, !loadingMoreChats else { return }
        loadingMoreChats = true
        defer { loadingMoreChats = false }
        let wanted = chatLimit + Self.chatPage
        guard let rows = try? await api.chats(limit: wanted + 1) else { return }
        chatLimit = wanted
        hasMoreChats = rows.count > wanted
        chats = Array(rows.filter { !$0.isArchived }.prefix(wanted))
    }

    func loadArchived() async {
        if let rows = try? await api.chats(limit: 500, archived: true) {
            // filtered here too: a server without archiving answers ordinary chats
            archivedChats = rows.filter(\.isArchived)
        }
        loadedArchived = true
    }

    /// Archiving only hides a chat from the list; nothing is closed or deleted.
    func setArchived(_ chat: StoredChat, _ archived: Bool) async throws {
        try await api.archiveChat(chat.chat_id, archived: archived)
        await refreshAll()
        await loadArchived()
    }

    /// The conversation as a Markdown file, ready for the share sheet.
    func exportMarkdown(_ session: ChatSession) async throws -> URL {
        try await api.exportMarkdown(chatId: session.chatId, title: session.title)
    }

    func loadSessions(projectId: String) async {
        sessions[projectId] = (try? await api.sessions(projectId: projectId)) ?? []
    }

    // MARK: - Socket

    private func onSocketOpen() {
        ws.send(["type": "sync"])
        // Watchers live on the socket and the server tears them all down when it
        // drops (fileview.ts), so every open file has to re-arm or it silently
        // stops updating while the panel still says "watching".
        for file in files.open where file.error == nil {
            ws.send(["type": "file.watch", "path": file.path])
        }
        // Every pty owned by the old socket was destroyed server-side (ws.ts), so
        // the emulator was showing a live-looking session that swallowed keys.
        terminal.socketReconnected()
        Task { await catchUpAll() }
    }

    /// Returning to the foreground. The socket cannot be trusted after a suspend
    /// (see `WebSocketClient.revalidate`), and whatever the server did meanwhile is
    /// only in the database — so prove the socket, then catch up either way.
    func appDidBecomeActive() {
        guard phase == .ready else { return }
        ws.revalidate()
        Task { await catchUpAll() }
    }

    /// After a reconnect, pull everything persisted while we were away.
    private func catchUpAll() async {
        for session in openSessions.values {
            let events = (try? await api.events(chatId: session.chatId, after: session.lastSeq)) ?? []
            for event in events { session.dispatch(event) }
        }
        await refreshAll()
    }

    private func dispatch(_ m: [String: Any]) {
        let type = m["type"] as? String ?? ""

        if type.hasPrefix("pty.") {
            // Before `lastEventAt`: it is @Published, so stamping it here made every
            // byte of terminal output invalidate every view observing the model.
            terminal.handle(m)
            return
        }
        // Connection health needs second-level precision, not a whole-app
        // invalidation for every streamed token.
        let now = Date()
        if lastEventAt == nil || now.timeIntervalSince(lastEventAt!) >= 1 {
            lastEventAt = now
        }
        if type == "file.changed" {
            files.handleChange(path: m["path"] as? String ?? "")
            return
        }
        if type == "config.changed" {
            // ~/.claude changed on disk — anything already loaded is stale. The
            // counter alone changed nothing, because the editors read a cached copy.
            configVersion &+= 1
            return
        }
        if type == "chat.deleted" {
            let chatId = m["chatId"] as? String ?? ""
            forget(chatId: chatId)
            return
        }
        if type == "server.draining" {
            // The server restarts once the answer in flight finishes; the socket
            // reconnects and replays on its own. Nothing here is an error.
            return
        }
        if type == "sync.state" {
            let alive = Set(((m["chats"] as? [[String: Any]]) ?? []).compactMap { $0["chatId"] as? String })
            for session in openSessions.values where session.running && !alive.contains(session.chatId) {
                session.running = false
                session.notice = "chat process ended — your next message resumes the session"
            }
            return
        }

        guard let chatId = m["chatId"] as? String else {
            // errors without a chat id still matter — ws.ts sends them for bad
            // messages of every kind
            if type == "error" { connectError = m["error"] as? String }
            return
        }
        let session = openSessions[chatId]
        session?.dispatch(m)

        if type == "chat.started" {
            // now the row exists server-side
            Task { await refreshAll() }
        }

        if type == "chat.permission_request" {
            // Build the notification from the payload, not from a session that may
            // not exist: a prompt arriving for a chat this launch has never opened
            // is precisely the one worth waking the phone for.
            let toolName = m["toolName"] as? String ?? "Tool"
            let input = m["input"] as? [String: Any] ?? [:]
            let request = PermissionRequest(
                requestId: m["requestId"] as? String ?? UUID().uuidString,
                toolName: toolName,
                title: ToolPresentation.permissionTitle(tool: toolName),
                command: ToolPresentation.target(tool: toolName, input: input, fallback: toolName),
                detail: ToolPresentation.permissionDetail(tool: toolName, input: input),
                cwd: session?.cwd,
                suggestionRule: nil,
                arrivedAt: Date()
            )
            let title = session?.title ?? chats.first { $0.chat_id == chatId }.map(ChatLabel.title(for:)) ?? "a chat"
            Notifications.shared.permissionArrived(chat: title, chatId: chatId, request: request)
        }
        if type == "chat.event",
           let event = m["event"] as? [String: Any],
           event["type"] as? String == "result",
           let session {
            Notifications.shared.turnFinished(chat: session.title, chatId: chatId, cost: session.costUSD)
        }
        if type == "chat.stalled", let session {
            // engine.ts emits chat.stalled for two different things: the 3-minute
            // watchdog and every recoverable auto-revive. Only the first is a stall.
            let text = (m["error"] as? String) ?? ""
            if text.localizedCaseInsensitiveContains("No output for 3 minutes") {
                Notifications.shared.stalled(chat: session.title, chatId: chatId)
            }
        }
    }

    // MARK: - Chats

    @discardableResult
    func newChat(cwd: String, model: String? = nil, permissionMode: String? = nil, effort: String? = nil) -> ChatSession {
        let chatId = "c\(Int(Date().timeIntervalSince1970 * 1000))-\(openSessions.count)"
        let session = ChatSession(chatId: chatId, cwd: cwd, title: (cwd as NSString).lastPathComponent)
        session.model = model ?? (chatDefaults.model.isEmpty ? nil : chatDefaults.model)
        session.permMode = permissionMode ?? (chatDefaults.permissionMode.isEmpty ? "default" : chatDefaults.permissionMode)
        session.effort = effort ?? chatDefaults.effort
        openSessions[chatId] = session
        remember(chatId)
        activeChatId = chatId
        ws.send([
            "type": "chat.start",
            "chatId": chatId,
            "cwd": cwd,
            "model": session.model ?? "",
            "permissionMode": session.permMode,
            "effort": session.effort,
        ])
        // The list is refreshed when the server answers chat.started — refreshing
        // now would race the row's own insertion and come back without it.
        return session
    }

    /// Opening a stored chat shows the pane first and replays into it — the
    /// transcript can be several megabytes, and a tap must never look ignored.
    func open(stored: StoredChat) {
        // On iPad the wide column follows the tab strip, so opening a chat while
        // Terminal is showing has to point that column back at the transcript.
        tab = .chats
        if let existing = openSessions[stored.chat_id], !existing.items.isEmpty {
            activeChatId = stored.chat_id
            return
        }
        let session = openSessions[stored.chat_id] ?? ChatSession(
            chatId: stored.chat_id,
            cwd: stored.cwd,
            title: ChatLabel.title(for: stored)
        )
        session.sessionId = stored.session_id
        session.costUSD = stored.cost_usd
        session.titleLocked = (stored.auto_title ?? 1) == 0
        session.model = stored.model ?? (chatDefaults.model.isEmpty ? nil : chatDefaults.model)
        session.permMode = stored.permission_mode ?? (chatDefaults.permissionMode.isEmpty ? "default" : chatDefaults.permissionMode)
        session.effort = stored.effort ?? chatDefaults.effort
        if stored.status == "error", let error = stored.error { session.error = error }
        openSessions[stored.chat_id] = session
        remember(stored.chat_id)
        activeChatId = stored.chat_id
        session.markReplaying(true)

        Task {
            do {
                let events = try await api.events(chatId: stored.chat_id, after: session.lastSeq)
                for event in events { session.dispatch(event) }
            } catch {
                // Never fail into a silently blank chat — say what happened.
                session.notice = "history could not be loaded (\((error as? APIError)?.errorDescription ?? error.localizedDescription)) — close and reopen to retry"
            }
            // A chat whose turn is still in flight must not be shown as idle: the
            // composer would offer to start a new turn over a running one.
            session.running = stored.status == "running"

            // Chats older than the SQLite event store replay to nothing; the
            // ~/.claude transcript is the history of record and fills the gap.
            if session.items.isEmpty, let sessionId = stored.session_id, !sessionId.isEmpty {
                if let entries = try? await api.transcript(session: sessionId, cwd: stored.cwd) {
                    session.hydrate(fromTranscript: entries)
                }
            }
            if stored.historyOnly, session.notice == nil, session.error == nil {
                session.notice = "The original session is no longer on disk — your next message continues in a fresh one, with this chat's stored history as context."
            }
            session.markReplaying(false)
            ws.send(["type": "sync"])
        }
    }

    /// Resume a CLI session from the Projects list. Same rule: pane first.
    func resume(project: ProjectInfo, session summary: SessionSummary) {
        // Already open? Focus it. Two panes on one server-side session race it.
        if let existing = openSessions.values.first(where: { $0.sessionId == summary.id }) {
            activeChatId = existing.chatId
            tab = .chats
            return
        }
        let chatId = "c\(Int(Date().timeIntervalSince1970 * 1000))-r\(openSessions.count)"
        let session = ChatSession(
            chatId: chatId,
            cwd: project.path ?? "",
            title: ChatLabel.title(title: summary.title, prompt: summary.lastPrompt)
        )
        session.sessionId = summary.id
        session.permMode = chatDefaults.permissionMode.isEmpty ? "default" : chatDefaults.permissionMode
        session.effort = chatDefaults.effort
        session.model = chatDefaults.model.isEmpty ? nil : chatDefaults.model
        openSessions[chatId] = session
        remember(chatId)
        activeChatId = chatId
        session.markReplaying(true)

        guard let cwd = project.path else {
            session.markReplaying(false)
            session.error = "This project's working directory could not be resolved, so the session cannot be resumed. Open it from the Terminal tab instead."
            return
        }

        // History first, from the console's own store: the server copies the
        // session's transcript into this chat's events once, and from then on it
        // replays like any other chat — including after Claude Code has deleted
        // the transcript. Only then is the session started, because resuming an id
        // whose transcript is gone just crashes the CLI and restarts it.
        Task {
            var onDisk = true
            do {
                try await api.importSession(chatId: chatId, projectId: project.id, sessionId: summary.id)
                let events = try await api.events(chatId: chatId, after: 0)
                for event in events { session.dispatch(event) }
                // replayed user messages flag the chat as mid-turn; nothing runs yet
                session.running = false
                if session.items.isEmpty {
                    session.notice = "This session has no messages yet — just send one."
                }
            } catch {
                if case APIError.http(404, _) = error { onDisk = false }
                let why = (error as? APIError)?.errorDescription ?? error.localizedDescription
                if onDisk {
                    session.notice = "Could not load this session's history (\(why)) — the session itself is fine, just keep chatting."
                } else {
                    session.notice = "This session's transcript is no longer on disk (Claude Code removes old transcripts), so there is no history to show. This is a fresh session in the same folder."
                    session.sessionId = nil
                }
            }
            session.markReplaying(false)
            var start: [String: Any] = [
                "type": "chat.start",
                "chatId": chatId,
                "cwd": cwd,
                "model": session.model ?? "",
                "permissionMode": session.permMode,
                "effort": session.effort,
            ]
            if onDisk { start["resume"] = summary.id }
            ws.send(start)
        }
    }

    /// A search hit that is a console chat: open that chat, never a second one
    /// over the same session. The chat may be beyond the loaded page or archived,
    /// so the hit itself carries enough to open it.
    func open(hit: ChatSearchHit) {
        guard let chatId = hit.chatId, let cwd = hit.cwd else { return }
        if let known = chats.first(where: { $0.chat_id == chatId })
            ?? archivedChats.first(where: { $0.chat_id == chatId }) {
            open(stored: known)
            openSessions[chatId]?.searchTarget = hit.matchText
            return
        }
        let updated = ISO8601DateFormatter.flexible(hit.mtime)?.timeIntervalSince1970 ?? Date().timeIntervalSince1970
        // what the hit alone can say; used only if the server cannot give the row
        let stub = StoredChat(
            chat_id: chatId, session_id: hit.sessionId.isEmpty ? nil : hit.sessionId, cwd: cwd,
            title: hit.title ?? hit.lastPrompt, model: nil, permission_mode: nil, effort: nil,
            status: "idle", pinned: 0, auto_title: 0, cost_usd: 0, error: nil,
            updated_at: updated * 1000
        )
        Task {
            let row = (try? await api.chat(chatId)) ?? stub
            open(stored: row)
            openSessions[chatId]?.searchTarget = hit.matchText
        }
    }

    func send(_ text: String, in session: ChatSession) {
        session.addLocalUserMessage(text)
        ws.send([
            "type": "chat.send",
            "chatId": session.chatId,
            "text": text,
            "cwd": session.cwd,
            "resume": session.sessionId ?? "",
            "model": session.model ?? "",
            "permissionMode": session.permMode == "default" ? "" : session.permMode,
            "effort": session.effort,
        ])
    }

    func interrupt(_ session: ChatSession) {
        ws.send(["type": "chat.interrupt", "chatId": session.chatId])
    }

    func answer(permission: PermissionRequest, in session: ChatSession, allow: Bool, always: Bool = false) {
        session.perms.removeAll { $0.requestId == permission.requestId }
        answer(chatId: session.chatId, requestId: permission.requestId, allow: allow, always: always)
    }

    /// AskUserQuestion: the answers are the point, so they travel with the allow.
    func answer(questions permission: PermissionRequest, in session: ChatSession, answers: [String: String]) {
        session.perms.removeAll { $0.requestId == permission.requestId }
        ws.send([
            "type": "chat.permission",
            "chatId": session.chatId,
            "requestId": permission.requestId,
            "allow": true,
            "always": false,
            "answers": answers,
        ])
    }

    /// Answering by id, so a notification action works whether or not the chat is
    /// open — the server only needs the chat id and the request id.
    func answer(chatId: String, requestId: String, allow: Bool, always: Bool = false) {
        openSessions[chatId]?.perms.removeAll { $0.requestId == requestId }
        ws.send([
            "type": "chat.permission",
            "chatId": chatId,
            "requestId": requestId,
            "allow": allow,
            "always": always,
        ])
    }

    func setModel(_ model: String, in session: ChatSession) {
        session.model = model.isEmpty ? nil : model
        // Omitting the key entirely is what tells the SDK "reset to the default";
        // sending "" asks it to use a model literally named empty string.
        var message: [String: Any] = ["type": "chat.set_model", "chatId": session.chatId]
        if !model.isEmpty { message["model"] = model }
        ws.send(message)
    }

    /// Permission mode takes effect at the next tool call; the running turn is not
    /// interrupted. Effort cannot do that — see `setEffort`.
    func setPermissionMode(_ mode: String, in session: ChatSession) {
        session.permMode = mode
        ws.send(["type": "chat.set_permission_mode", "chatId": session.chatId, "mode": mode])
    }

    /// Effort is a spawn-time CLI flag, so the server respawns the session with
    /// `resume` to apply it. Instant when idle, deferred when a turn is in flight.
    func setEffort(_ effort: String, in session: ChatSession) {
        let running = session.running
        session.effort = effort
        session.notice = running
            ? "effort → \(effort.isEmpty ? "settings default" : effort); applies when this turn finishes"
            : "effort → \(effort.isEmpty ? "settings default" : effort) (session restarted, history kept)"
        ws.send(["type": "chat.set_effort", "chatId": session.chatId, "effort": effort])
    }

    func closeChat(_ chatId: String) {
        ws.send(["type": "chat.close", "chatId": chatId])
        openSessions.removeValue(forKey: chatId)
        openOrder.removeAll { $0 == chatId }
        // Popping back to the list is honest; pushing whichever other chat happened
        // to hash first is not.
        if activeChatId == chatId { activeChatId = nil }
    }

    func deleteChat(_ chatId: String) async throws {
        // Server first, and the error propagates: a delete that quietly failed
        // while the row vanished locally is indistinguishable from one that worked.
        try await api.deleteChat(chatId)
        forget(chatId: chatId)
        await refreshAll()
    }

    func rename(_ chatId: String, to title: String) async {
        openSessions[chatId]?.title = title
        openSessions[chatId]?.titleLocked = true
        try? await api.renameChat(chatId, title: title)
        await refreshAll()
    }

    func togglePin(_ chat: StoredChat) async {
        try? await api.pinChat(chat.chat_id, pinned: !chat.isPinned)
        await refreshAll()
    }

    private func forget(chatId: String) {
        openSessions.removeValue(forKey: chatId)
        openOrder.removeAll { $0 == chatId }
        chats.removeAll { $0.chat_id == chatId }
        archivedChats.removeAll { $0.chat_id == chatId }
        if activeChatId == chatId { activeChatId = nil }
    }

    private func remember(_ chatId: String) {
        if !openOrder.contains(chatId) { openOrder.append(chatId) }
    }

    // MARK: - Terminal plumbing

    func openTerminal(_ mode: PtyMode, cwd: String? = nil, resume: String? = nil) {
        terminal.open(mode: mode, cwd: cwd, resume: resume)
    }

    /// claudeconsole://chat/<id> · //terminal · //browser · //settings · //config
    func handle(deepLink url: URL) {
        guard url.scheme == "claudeconsole" else { return }
        switch url.host {
        case "chat":
            let chatId = url.pathComponents.dropFirst().first ?? ""
            guard !chatId.isEmpty else { return }
            tab = .chats
            openByIdOrFetch(chatId)
        case "openfile":
            // the same entry point a path chip in the transcript uses
            let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "path" })?.value
            if let path, !path.isEmpty {
                tab = .chats
                files.openFile(path)
            }
        case "terminal": tab = .terminal
        case "settings": tab = .settings
        case "browser": tab = .browser
        case "config": tab = .settings
        default: break
        }
    }

    /// Demo-mode only: attach to a server without the login flow, so the event
    /// paths (streaming, permissions, notifications) can be exercised.
    func attachForDemo(url: URL) {
        api.rebase(url)
        // Real home comes back from /api/status in refreshAll; the fixture value is
        // only what path-shortening uses until it does.
        files.serverHome = ConsoleDefaults.serverHome
        ws.connect(baseURL: url)
        Task {
            await Notifications.shared.requestAuthorizationIfNeeded()
            await refreshAll()
        }
    }

    /// Route to a chat by id, fetching the list first if it is not known yet —
    /// assigning `activeChatId` for a chat with no session pushed a blank screen.
    func openByIdOrFetch(_ chatId: String) {
        if let stored = chats.first(where: { $0.chat_id == chatId })
            ?? archivedChats.first(where: { $0.chat_id == chatId }) {
            open(stored: stored)
            return
        }
        Task {
            await refreshAll()
            if let stored = chats.first(where: { $0.chat_id == chatId }) {
                open(stored: stored)
            } else if let stored = try? await api.chat(chatId) {
                // older than the loaded page, or archived
                open(stored: stored)
            } else if openSessions[chatId] != nil {
                activeChatId = chatId
            } else {
                connectError = "That chat no longer exists on the server."
            }
        }
    }

    func retryConnection() {
        guard let url = URL(string: host) else { return }
        ws.connect(baseURL: url)
        Task { await refreshAll() }
    }
}

/// S2 rule: never surface a raw session id as a title.
enum ChatLabel {
    static func title(for chat: StoredChat) -> String {
        title(title: chat.title, prompt: nil, when: chat.updated_at)
    }

    static func title(title: String?, prompt: String?, when: Double? = nil, whenISO: String? = nil) -> String {
        if let title, !title.isEmpty, !isSessionId(title) { return title }
        if let prompt, !prompt.isEmpty { return String(prompt.prefix(48)) }
        if let when { return "Untitled · \(relative(from: when))" }
        // §8: "Untitled · 9m ago" — never a bare "Untitled".
        if let whenISO { return "Untitled · \(relative(fromISO: whenISO))" }
        return "Untitled"
    }

    private static func isSessionId(_ text: String) -> Bool {
        text.hasPrefix("session ") || text.range(of: "^[0-9a-f-]{8,}$", options: .regularExpression) != nil
    }

    static func relative(from millis: Double) -> String {
        relative(from: Date(timeIntervalSince1970: millis / 1000))
    }

    /// The sessions list hands back ISO-8601 strings; §8 says relative time, with
    /// the absolute value one tap away — never a raw timestamp on the row.
    static func relative(fromISO iso: String) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: iso) { return relative(from: date) }
        formatter.formatOptions = [.withInternetDateTime]
        if let date = formatter.date(from: iso) { return relative(from: date) }
        return iso
    }

    /// The absolute form, for the detail line behind a tap.
    static func absolute(fromISO iso: String) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = parser.date(from: iso) ?? {
            parser.formatOptions = [.withInternetDateTime]
            return parser.date(from: iso)
        }()
        guard let date else { return iso }
        let display = DateFormatter()
        display.dateStyle = .medium
        display.timeStyle = .short
        return display.string(from: date)
    }

    static func relative(from date: Date) -> String {
        let seconds = Date().timeIntervalSince(date)
        if seconds < 60 { return "just now" }
        if seconds < 3600 { return "\(Int(seconds / 60))m ago" }
        if seconds < 86_400 { return "\(Int(seconds / 3600))h ago" }
        if seconds < 172_800 { return "yesterday" }
        return "\(Int(seconds / 86_400))d ago"
    }
}

extension ISO8601DateFormatter {
    /// The server writes fractional seconds; older rows may not have them.
    static func flexible(_ iso: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: iso) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: iso)
    }
}
