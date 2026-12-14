import Foundation

enum APIError: LocalizedError {
    case badURL
    case unauthorized
    case http(Int, String)
    case unreachable(String, underlying: String?)
    /// The OS refused the connection before it left the device — App Transport
    /// Security, or the local-network permission. Not the same as "host is down".
    case blocked(String)
    case decoding(String)

    var errorDescription: String? {
        switch self {
        case .badURL: return "That server address is not a URL."
        case .unauthorized: return "That password was refused. The server is fine — this is the wrong secret."
        case .http(let code, let body): return body.isEmpty ? "The server answered \(code)." : body
        case .unreachable(let host, let underlying):
            return underlying.map { "Nothing answered from \(host) — \($0)" } ?? "Nothing answered from \(host)."
        case .blocked(let why): return why
        case .decoding(let what): return "The server sent something this app could not read (\(what))."
        }
    }
}

/// REST half of the console protocol. The WebSocket half is `WebSocketClient`.
///
/// Auth is one password: POST /api/login sets an httpOnly `cc_session` cookie,
/// which we lift out of the cookie store and keep in the keychain so the password
/// is typed exactly once per device.
/// Honours the same per-host trust store the socket uses.
private final class TrustingSessionDelegate: NSObject, URLSessionDelegate {
    func urlSession(_ session: URLSession,
                    didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              TrustStore.shared.isTrusted(host: challenge.protectionSpace.host) else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

final class APIClient {
    private(set) var baseURL: URL
    private let session: URLSession
    private let decoder = JSONDecoder()

    private let trustDelegate = TrustingSessionDelegate()

    init(baseURL: URL) {
        self.baseURL = baseURL
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = HTTPCookieStorage.shared
        config.httpCookieAcceptPolicy = .always
        config.timeoutIntervalForRequest = 20
        config.waitsForConnectivity = false
        // Without a delegate the "trusted once, per device" promise on the connect
        // screen was unreachable: a self-signed host failed here, before anything
        // could ever record the trust decision.
        self.session = URLSession(configuration: config, delegate: trustDelegate, delegateQueue: nil)
    }

    /// Accept the certificate for this host from now on, then retry.
    func trustCertificate() {
        guard let host = baseURL.host else { return }
        TrustStore.shared.trust(host: host)
    }

    func rebase(_ url: URL) { baseURL = url }

    // MARK: request plumbing

    private func request(_ method: String, _ path: String, query: [String: String] = [:], body: Data? = nil, contentType: String? = "application/json") throws -> URLRequest {
        guard var comps = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false) else {
            throw APIError.badURL
        }
        if !query.isEmpty {
            comps.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        guard let url = comps.url else { throw APIError.badURL }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.httpBody = body
        if let contentType, body != nil { req.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        req.setValue("gzip, deflate", forHTTPHeaderField: "Accept-Encoding")
        return req
    }

    @discardableResult
    private func send(_ req: URLRequest) async throws -> Data {
        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else { return data }
            if http.statusCode == 401 { throw APIError.unauthorized }
            guard (200..<300).contains(http.statusCode) else {
                throw APIError.http(http.statusCode, Self.serverMessage(from: data))
            }
            return data
        } catch let error as APIError {
            throw error
        } catch let error as URLError {
            let host = baseURL.host ?? baseURL.absoluteString
            switch error.code {
            case .appTransportSecurityRequiresSecureConnection:
                throw APIError.blocked("iOS blocked the connection because it is not encrypted. Use https://, or allow cleartext for this host.")
            case .notConnectedToInternet, .networkConnectionLost:
                throw APIError.blocked("This device has no network connection.")
            case .cannotFindHost, .dnsLookupFailed:
                throw APIError.unreachable(host, underlying: "the name could not be resolved")
            case .cannotConnectToHost:
                throw APIError.unreachable(host, underlying: "nothing is listening on that port, or the route is blocked")
            case .timedOut:
                throw APIError.unreachable(host, underlying: "it timed out")
            case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
                 .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid:
                throw APIError.blocked("The server's certificate was not accepted. Trust it once for this host, or use http:// on a private network.")
            default:
                throw APIError.unreachable(host, underlying: error.localizedDescription)
            }
        } catch {
            throw APIError.unreachable(baseURL.host ?? baseURL.absoluteString, underlying: error.localizedDescription)
        }
    }

    /// The server's errors are `{"error": "..."}` — show its own words, not ours.
    private static func serverMessage(from data: Data) -> String {
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let message = obj["error"] as? String { return message }
        return String(data: data, encoding: .utf8) ?? ""
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try decoder.decode(T.self, from: data) }
        catch { throw APIError.decoding(String(describing: T.self)) }
    }

    private func json(_ object: [String: Any]) -> Data {
        (try? JSONSerialization.data(withJSONObject: object)) ?? Data()
    }

    // MARK: auth

    func login(password: String) async throws {
        // Start from a clean jar, or the cookie this call is about to be given
        // may never be the one that gets sent (see `clearSessionCookies`).
        clearSessionCookies()
        let req = try request("POST", "api/login", body: json(["password": password]))
        try await send(req)
    }

    /// Drop every `cc_session` this device holds for the server.
    ///
    /// The cookie jar is keyed by (name, domain, path), and a cookie built by
    /// hand in `restore` does not reliably land under the same domain string as
    /// one parsed from a `Set-Cookie` header. Two entries then both match the
    /// request and both are sent — `cc_session=stale; cc_session=fresh` — and
    /// the server reads the first one it sees. A dead token therefore kept
    /// winning over the token just issued: every login returned 200 and every
    /// authenticated call after it returned 401, for ever.
    private func clearSessionCookies() {
        let host = baseURL.host ?? ""
        for cookie in HTTPCookieStorage.shared.cookies ?? []
        where cookie.name == "cc_session"
            && (cookie.domain == host || cookie.domain == "." + host || host.hasSuffix(cookie.domain)) {
            HTTPCookieStorage.shared.deleteCookie(cookie)
        }
    }

    func me() async throws -> Bool {
        let data = try await send(try request("GET", "api/me"))
        let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (obj?["authed"] as? Bool) ?? false
    }

    /// Ends one specific session on the server.
    ///
    /// Deliberately not on `session`: /api/logout answers with `Set-Cookie:
    /// cc_session=; Max-Age=0`, and every client here shares
    /// `HTTPCookieStorage.shared`. A sign-out fired without waiting could
    /// therefore land *after* the next sign-in and wipe the brand-new cookie —
    /// which is exactly how signing in again kept bouncing straight back to
    /// "that session expired". An ephemeral session has its own cookie jar, so
    /// the response cannot reach into ours, and naming the token means it can
    /// only ever end the session it was given.
    func logout(token: String) async throws {
        var req = try request("POST", "api/logout")
        req.setValue("cc_session=\(token)", forHTTPHeaderField: "Cookie")
        let ephemeral = URLSession(configuration: .ephemeral, delegate: trustDelegate, delegateQueue: nil)
        defer { ephemeral.finishTasksAndInvalidate() }
        _ = try? await ephemeral.data(for: req)
    }

    /// The session cookie, so it can live in the keychain rather than being retyped.
    func sessionCookie() -> HTTPCookie? {
        HTTPCookieStorage.shared.cookies(for: baseURL)?.first { $0.name == "cc_session" }
    }

    func restore(cookieValue: String) {
        guard let host = baseURL.host else { return }
        clearSessionCookies()
        let cookie = HTTPCookie(properties: [
            .domain: host,
            .path: "/",
            .name: "cc_session",
            .value: cookieValue,
            .secure: baseURL.scheme == "https" ? "TRUE" : "FALSE",
            .expires: Date().addingTimeInterval(60 * 60 * 24 * 30),
        ])
        if let cookie { HTTPCookieStorage.shared.setCookie(cookie) }
    }

    // MARK: reads

    func status() async throws -> ServerStatus {
        try decode(ServerStatus.self, try await send(try request("GET", "api/status")))
    }

    /// An older server ignores all three parameters and answers its latest 30.
    func chats(limit: Int = 30, offset: Int = 0, archived: Bool = false) async throws -> [StoredChat] {
        let query = ["limit": String(limit), "offset": String(offset), "archived": archived ? "1" : "0"]
        return try decode([StoredChat].self, try await send(try request("GET", "api/chats", query: query)))
    }

    /// One chat row, wherever it sits in the list (beyond the loaded page, archived).
    func chat(_ chatId: String) async throws -> StoredChat {
        try decode(StoredChat.self, try await send(try request("GET", "api/chats/\(chatId)")))
    }

    /// Copies a CLI session's transcript into the chat's own event store, once.
    /// Throws `.http(404, …)` when Claude Code has already deleted the transcript.
    func importSession(chatId: String, projectId: String, sessionId: String) async throws {
        try await send(try request("POST", "api/chats/\(chatId)/import",
                                   body: json(["projectId": projectId, "sessionId": sessionId])))
    }

    func archiveChat(_ chatId: String, archived: Bool) async throws {
        try await send(try request("PATCH", "api/chats/\(chatId)", body: json(["archived": archived])))
    }

    /// The conversation as Markdown, written to a temporary file for the share sheet.
    func exportMarkdown(chatId: String, title: String) async throws -> URL {
        let data = try await send(try request("GET", "api/chats/\(chatId)/export"))
        let safe = title.components(separatedBy: CharacterSet.alphanumerics.union(.init(charactersIn: " -_")).inverted)
            .joined().trimmingCharacters(in: .whitespaces)
        let destination = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(safe.isEmpty ? chatId : String(safe.prefix(60))).md")
        try data.write(to: destination, options: .atomic)
        return destination
    }

    /// Replay. The server ships the stored event JSON raw and gzipped; this is the
    /// biggest response in the protocol, so it is decoded once and handed over whole.
    /// One response is capped at 5000 rows and a subagent fan-out writes thousands, so
    /// this pages until the end — a replay that stopped early froze the chat mid-turn.
    func events(chatId: String, after: Int) async throws -> [[String: Any]] {
        var all: [[String: Any]] = []
        var cursor = after
        while true {
            let data = try await send(try request("GET", "api/chats/\(chatId)/events", query: ["after": String(cursor)]))
            let page = (try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
            all += page
            guard let last = page.last?["id"] as? Int, last > cursor else { return all }
            cursor = last
        }
    }

    /// Hybrid hydration: chats whose events predate the SQLite store replay to
    /// nothing, and the canonical ~/.claude transcript fills the gap.
    func transcript(session: String, cwd: String) async throws -> [[String: Any]] {
        let data = try await send(try request("GET", "api/transcript", query: ["session": session, "cwd": cwd]))
        return (try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
    }

    /// The transcript of a CLI session listed under Projects & sessions. This is
    /// the only way those chats have any history: they were never in the console's
    /// event store, so there is nothing to replay — ~/.claude is the record.
    func projectTranscript(projectId: String, sessionId: String) async throws -> [[String: Any]] {
        let data = try await send(try request("GET", "api/projects/\(projectId)/sessions/\(sessionId)/transcript"))
        return (try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
    }

    func projects() async throws -> [ProjectInfo] {
        try decode([ProjectInfo].self, try await send(try request("GET", "api/projects")))
    }

    func sessions(projectId: String) async throws -> [SessionSummary] {
        try decode([SessionSummary].self, try await send(try request("GET", "api/projects/\(projectId)/sessions")))
    }

    func chatSearch(_ query: String) async throws -> ChatSearchResponse {
        try decode(ChatSearchResponse.self, try await send(try request("GET", "api/chat-search", query: ["q": query])))
    }

    func dirs(path: String?) async throws -> DirListing {
        let query = path.map { ["path": $0] } ?? [:]
        return try decode(DirListing.self, try await send(try request("GET", "api/fs/dirs", query: query)))
    }

    func file(path: String) async throws -> FileViewPayload {
        try decode(FileViewPayload.self, try await send(try request("GET", "api/file", query: ["path": path])))
    }

    /// Fetch a file's bytes to a temporary URL, so it can be shared or opened —
    /// handing /api/file/raw to Safari 401s, because the cookie is ours, not its.
    func downloadToTemp(path: String) async throws -> URL {
        guard let url = rawFileURL(path: path, download: true) else { throw APIError.badURL }
        let data = try await send(URLRequest(url: url))
        let destination = FileManager.default.temporaryDirectory
            .appendingPathComponent((path as NSString).lastPathComponent)
        try data.write(to: destination, options: .atomic)
        return destination
    }

    /// A rendered preview: the server folds the page's own local scripts, styles
    /// and images into it, so it draws itself with nothing left to fetch.
    func previewHTML(path: String) async throws -> String {
        let encoded = path.split(separator: "/").map { part in
            part.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? String(part)
        }.joined(separator: "/")
        let data = try await send(try request("GET", "api/preview/\(encoded)"))
        return String(data: data, encoding: .utf8) ?? String(decoding: data, as: UTF8.self)
    }

    /// Raw bytes through our own session, so the cookie goes with them.
    func rawData(path: String) async throws -> Data {
        guard let url = rawFileURL(path: path) else { throw APIError.badURL }
        return try await send(URLRequest(url: url))
    }

    func rawFileURL(path: String, download: Bool = false) -> URL? {
        var comps = URLComponents(url: baseURL.appendingPathComponent("api/file/raw"), resolvingAgainstBaseURL: false)
        var items = [URLQueryItem(name: "path", value: path)]
        if download { items.append(URLQueryItem(name: "download", value: "1")) }
        comps?.queryItems = items
        return comps?.url
    }

    func services() async throws -> [ServiceInfo] {
        try decode([ServiceInfo].self, try await send(try request("GET", "api/settings/services")))
    }

    /// The VNC stack the Browser tab streams from — the web settings page can
    /// start and stop it, so this one can too.
    func vncState(desktop: Bool) async throws -> Bool {
        let data = try await send(try request("GET", desktop ? "api/settings/desktop" : "api/settings/vnc"))
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (obj?["on"] as? Bool) ?? false
    }

    func setVNC(on: Bool, desktop: Bool) async throws {
        try await send(try request("POST", desktop ? "api/settings/desktop" : "api/settings/vnc", body: json(["on": on])))
    }

    func setEnvKey(_ key: String, value: String) async throws {
        try await send(try request("PUT", "api/settings/env", body: json(["key": key, "value": value])))
    }

    func deleteEnvKey(_ key: String) async throws {
        try await send(try request("DELETE", "api/settings/env", body: json(["key": key])))
    }

    /// Config-centre listings. Each returns whatever the server has; the editors
    /// then go through the ordinary file routes.
    /// Scoped settings. Going through /api/file/save instead wrote project edits
    /// into the user file and skipped the server's JSON + schema validation.
    func configSettings(scope: String, dir: String?) async throws -> (path: String, content: String) {
        var query = ["scope": scope]
        if let dir { query["dir"] = dir }
        let data = try await send(try request("GET", "api/config/settings", query: query))
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (obj?["path"] as? String ?? "", obj?["content"] as? String ?? "{}")
    }

    func saveConfigSettings(scope: String, dir: String?, content: String) async throws {
        var body: [String: Any] = ["scope": scope, "content": content]
        if let dir { body["dir"] = dir }
        try await send(try request("PUT", "api/config/settings", body: json(body)))
    }

    /// CLAUDE.md across the scopes the server knows about.
    func claudeMarkdown(dir: String?) async throws -> [[String: Any]] {
        var query: [String: String] = [:]
        if let dir { query["dir"] = dir }
        let data = try await send(try request("GET", "api/config/claudemd", query: query))
        if let array = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] { return array }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
        return obj.values.compactMap { $0 as? [String: Any] }
    }

    func configList(_ kind: String) async throws -> [[String: Any]] {
        let data = try await send(try request("GET", "api/config/\(kind)"))
        if let array = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] { return array }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
        // skills/agents come back as { user: [...], project: [...] } and mcp as
        // { servers: [...] }. Iterating `obj.values` picked whichever the hash
        // seed put first, so the list was right or empty at random per launch.
        var out: [[String: Any]] = []
        for key in ["user", "project", "local", "servers"] {
            if let array = obj[key] as? [[String: Any]] { out += array }
        }
        return out
    }

    func envKeys() async throws -> [EnvKeyInfo] {
        try decode([EnvKeyInfo].self, try await send(try request("GET", "api/settings/env")))
    }

    // MARK: writes

    func saveFile(path: String, content: String) async throws -> Double {
        let data = try await send(try request("PUT", "api/file/save", body: json(["path": path, "content": content])))
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (obj?["mtimeMs"] as? Double) ?? 0
    }

    func renameChat(_ chatId: String, title: String) async throws {
        try await send(try request("PATCH", "api/chats/\(chatId)", body: json(["title": title])))
    }

    func pinChat(_ chatId: String, pinned: Bool) async throws {
        try await send(try request("PATCH", "api/chats/\(chatId)", body: json(["pinned": pinned])))
    }

    func deleteChat(_ chatId: String) async throws {
        try await send(try request("DELETE", "api/chats/\(chatId)"))
    }

    func restartService(_ name: String) async throws {
        try await send(try request("POST", "api/settings/services", body: json(["unit": name, "action": "restart"])))
    }

    func changePassword(_ password: String) async throws {
        try await send(try request("POST", "api/settings/password", body: json(["password": password])))
    }

    /// Uploads land in a jail root; the agent is handed paths, never bytes.
    func upload(_ files: [(name: String, data: Data, mime: String)]) async throws -> [UploadedFile] {
        let boundary = "cc-\(UUID().uuidString)"
        var body = Data()
        for file in files {
            body.append("--\(boundary)\r\n".data(using: .utf8)!)
            body.append("Content-Disposition: form-data; name=\"files\"; filename=\"\(file.name)\"\r\n".data(using: .utf8)!)
            body.append("Content-Type: \(file.mime)\r\n\r\n".data(using: .utf8)!)
            body.append(file.data)
            body.append("\r\n".data(using: .utf8)!)
        }
        body.append("--\(boundary)--\r\n".data(using: .utf8)!)
        var req = try request("POST", "api/upload", body: body, contentType: nil)
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        let data = try await send(req)
        let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard let files = obj?["files"] else { return [] }
        let filesData = try JSONSerialization.data(withJSONObject: files)
        return try decode([UploadedFile].self, filesData)
    }

    // MARK: - Today: todos, calendar, briefing (server/src/planner.ts, briefing.ts)

    func todos() async throws -> [Todo] {
        try decode([Todo].self, try await send(try request("GET", "api/todos")))
    }

    func addTodo(text: String, due: String? = nil, priority: Int = 1, repeat repeatOption: Repeat = .none, source: String = "user") async throws -> Todo {
        var body: [String: Any] = ["text": text, "priority": priority, "repeat": repeatOption.rawValue, "source": source]
        if let due { body["due"] = due }
        return try decode(Todo.self, try await send(try request("POST", "api/todos", body: json(body))))
    }

    /// `due: .some(nil)` clears the due date; `.none` (the default) leaves it alone.
    func updateTodo(_ id: Int, text: String? = nil, done: Bool? = nil, due: String?? = nil, priority: Int? = nil, repeat repeatOption: Repeat? = nil) async throws -> Todo {
        var body: [String: Any] = [:]
        if let text { body["text"] = text }
        if let done { body["done"] = done }
        if let due { body["due"] = due ?? NSNull() }
        if let priority { body["priority"] = priority }
        if let repeatOption { body["repeat"] = repeatOption.rawValue }
        return try decode(Todo.self, try await send(try request("PATCH", "api/todos/\(id)", body: json(body))))
    }

    func deleteTodo(_ id: Int) async throws {
        try await send(try request("DELETE", "api/todos/\(id)"))
    }

    /// Breaks one todo into 3-6 concrete steps — the same move the briefing's
    /// quest makes, available on anything typed by hand.
    func breakdownTodo(_ id: Int) async throws -> [Todo] {
        struct Response: Decodable { let steps: [Todo] }
        let data = try await send(try request("POST", "api/todos/\(id)/breakdown"))
        return try decode(Response.self, data).steps
    }

    func events(from: String, to: String) async throws -> [CalEvent] {
        try decode([CalEvent].self, try await send(try request("GET", "api/events", query: ["from": from, "to": to])))
    }

    func addEvent(title: String, start: String, end: String? = nil, allDay: Bool = false, notes: String? = nil) async throws -> CalEvent {
        var body: [String: Any] = ["title": title, "start": start, "allDay": allDay]
        if let end { body["end"] = end }
        if let notes { body["notes"] = notes }
        return try decode(CalEvent.self, try await send(try request("POST", "api/events", body: json(body))))
    }

    func deleteEvent(_ id: Int) async throws {
        try await send(try request("DELETE", "api/events/\(id)"))
    }

    /// Never generates before the configured hour — see the server's own doc
    /// comment on this route; a `scheduled` status with yesterday's payload is
    /// the correct answer before then, not an error.
    func briefingToday() async throws -> BriefingState {
        try decode(BriefingState.self, try await send(try request("GET", "api/briefing/today")))
    }

    /// Returns as soon as the run *starts* — the run itself can take minutes.
    /// Rate-limited to once every ten minutes. The server's 429 body is a full
    /// `BriefingState` (the previous good briefing, with `error` explaining the
    /// wait) — but `send()` treats any non-2xx as a hard failure and throws
    /// before decoding, so only the `error` string survives, via
    /// `APIError.http`'s message; the caller sees a clear reason for the
    /// failure, not a blank error, it just isn't a `BriefingState` doing it.
    func regenerateBriefing() async throws -> BriefingState {
        try decode(BriefingState.self, try await send(try request("POST", "api/briefing/regenerate")))
    }

    func markBriefingRead(item: String, read: Bool, date: String) async throws {
        try await send(try request("POST", "api/briefing/read", body: json(["item": item, "read": read, "date": date])))
    }

    struct QuestResponse: Decodable { let quest: QuestRow?; let streak: Int; let done30: Int }

    /// Accepting turns the quest into a real todo (parent + its steps as
    /// children) — the server does that, this just relays the intent.
    func setQuest(title: String, accepted: Bool? = nil, done: Bool? = nil) async throws -> QuestResponse {
        var body: [String: Any] = ["title": title]
        if let accepted { body["accepted"] = accepted }
        if let done { body["done"] = done }
        return try decode(QuestResponse.self, try await send(try request("POST", "api/briefing/quest", body: json(body))))
    }

    struct ReflectResponse: Decodable { let reflection: ReflectionRow?; let progress: Progress }

    /// What you write is read only by tomorrow's briefing — see the server's
    /// prompt-building code for exactly how, and nowhere else.
    func saveReflection(_ answer: String) async throws -> ReflectResponse {
        try decode(ReflectResponse.self, try await send(try request("POST", "api/briefing/reflect", body: json(["answer": answer]))))
    }

    // MARK: - Steering the briefing

    struct NotesResponse: Decodable { var note: BriefingNote?; let notes: [BriefingNote] }

    /// "Tell the briefing": a dated standing instruction every future briefing
    /// prompt reads. The one channel that reaches it — a chat never does.
    func addBriefingNote(_ text: String) async throws -> NotesResponse {
        try decode(NotesResponse.self, try await send(try request("POST", "api/briefing/notes", body: json(["text": text]))))
    }

    func deleteBriefingNote(_ id: Int) async throws -> [BriefingNote] {
        try decode(NotesResponse.self, try await send(try request("DELETE", "api/briefing/notes/\(id)"))).notes
    }

    /// Take one of the alternatives the model offered instead. The server
    /// remembers the rejected title for a fortnight, and refuses (409) once the
    /// quest has been started — un-accept it first.
    func swapQuest(to title: String?) async throws -> BriefingState {
        var body: [String: Any] = [:]
        if let title { body["title"] = title }
        return try decode(BriefingState.self, try await send(try request("POST", "api/briefing/quest/swap", body: json(body))))
    }

    struct ReactResponse: Decodable { let reactions: [String: Int] }

    /// More like this (1) / less like this (-1) / neither (0) — taste the next
    /// briefing is written to.
    func reactToBriefingItem(item: String, title: String, reaction: Int, date: String) async throws -> [String: Int] {
        let body: [String: Any] = ["item": item, "title": title, "reaction": reaction, "date": date]
        return try decode(ReactResponse.self, try await send(try request("POST", "api/briefing/react", body: json(body)))).reactions
    }

    // MARK: - The news collector (server/src/news.ts)

    func newsStatus() async throws -> NewsStatus {
        try decode(NewsStatus.self, try await send(try request("GET", "api/news/status")))
    }

    struct NewsArchive: Decodable { let dir: String; let entries: [NewsArchiveEntry] }

    /// Built from the folder, not the run table, so days written by hand count.
    func newsArchive() async throws -> NewsArchive {
        try decode(NewsArchive.self, try await send(try request("GET", "api/news/archive")))
    }

    func newsDay(_ date: String) async throws -> NewsDay {
        try decode(NewsDay.self, try await send(try request("GET", "api/news/day/\(date)")))
    }

    struct CollectResponse: Decodable { var run: NewsRun?; let running: Bool }

    /// Runs a collection now. Rate-limited server-side to once every ten
    /// minutes for a day that is already `ready` — a 429 there is a message to
    /// show, not a failure to retry.
    func collectNews(date: String? = nil, force: Bool = false) async throws -> CollectResponse {
        var body: [String: Any] = ["force": force]
        if let date { body["date"] = date }
        return try decode(CollectResponse.self, try await send(try request("POST", "api/news/collect", body: json(body))))
    }

    struct SavedNewsResponse: Decodable { let items: [SavedNewsItem] }

    func savedNews() async throws -> [SavedNewsItem] {
        try decode(SavedNewsResponse.self, try await send(try request("GET", "api/news/saved"))).items
    }

    struct SaveNewsResponse: Decodable { let saved: SavedNewsItem; let existed: Bool; let count: Int }

    /// Idempotent per story and day: saving something already saved returns the
    /// existing row with `existed: true` rather than a duplicate.
    func saveNews(date: String, title: String, url: String?, source: String?, half: Half,
                  why: String?, summary: String?, icon: String?) async throws -> SaveNewsResponse {
        var body: [String: Any] = ["date": date, "title": title, "half": half.rawValue]
        if let url { body["url"] = url }
        if let source { body["source"] = source }
        if let why { body["why"] = why }
        if let summary { body["summary"] = summary }
        if let icon { body["icon"] = icon }
        return try decode(SaveNewsResponse.self, try await send(try request("POST", "api/news/saved", body: json(body))))
    }

    func unsaveNews(_ id: Int) async throws {
        try await send(try request("DELETE", "api/news/saved/\(id)"))
    }

    struct NewsReadResponse: Decodable { let read: [String] }

    /// Archive read marks land in the same table as the briefing's, so they
    /// count toward the same badges — hence a `news:`-prefixed key.
    func markNewsRead(date: String, item: String, read: Bool) async throws -> [String] {
        let body: [String: Any] = ["date": date, "item": item, "read": read]
        return try decode(NewsReadResponse.self, try await send(try request("POST", "api/news/read", body: json(body)))).read
    }
}
