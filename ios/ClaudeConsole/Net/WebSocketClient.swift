import Foundation

/// The single socket everything rides on: chat events, terminal bytes, file
/// notices and permission requests. It drops (phone sleeps, network switches)
/// and reconnects, and on reconnect the client replays persisted events from a
/// per-chat cursor — so a burst of history on wake is normal, not a bug.
///
/// Every mutation happens on the main queue. URLSession delivers completions on
/// an arbitrary queue, and the retry path touches `task`, `pingTimer` and the
/// backoff counter from all of them: left unserialised, a receive failure, a
/// failed send and a failed ping could each queue their own reconnect and open
/// three sockets.
final class WebSocketClient: NSObject {
    enum State: Equatable {
        case idle
        case connecting
        case open
        /// Waiting to retry; the UI shows the countdown rather than a dead banner.
        case waiting(seconds: Int)
        case failed(String)
    }

    private var task: URLSessionWebSocketTask?
    private var session: URLSession!
    private var url: URL?
    /// The http(s) URL the cookie was stored against. HTTPCookieStorage matches on
    /// scheme, and asking it for cookies for a `ws://` URL can come back empty —
    /// which means the upgrade goes out unauthenticated, the server closes it 4401
    /// (ws.ts), and the app sits there with no events at all: no streaming, no
    /// permission prompts, no notifications.
    private var cookieURL: URL?
    private var retry = 0
    private var deliberateClose = false
    private var retryScheduled = false
    private var pingTimer: Timer?
    /// Bumped on every `open()`. A retry scheduled before the bump belongs to a
    /// socket we have already replaced, and must not cancel the live one.
    private var generation = 0
    /// Anything sent while the socket is down waits here. Without it a message
    /// typed during a reconnect vanished, leaving the bubble under "working…"
    /// for ever — and a `pty.open` lost this way left the Terminal on
    /// "Reattaching…" with nothing on the way.
    private var outbox: [String] = []
    private let outboxLimit = 64

    /// Messages arrive here on the main thread, already parsed.
    var onMessage: (([String: Any]) -> Void)?
    var onState: ((State) -> Void)?

    private(set) var state: State = .idle {
        didSet { if state != oldValue { onState?(state) } }
    }

    override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    }

    func connect(baseURL: URL) {
        guard var comps = URLComponents(url: baseURL.appendingPathComponent("api/ws"), resolvingAgainstBaseURL: false) else { return }
        comps.scheme = baseURL.scheme == "https" ? "wss" : "ws"
        guard let wsURL = comps.url else { return }
        onMain {
            if self.url != wsURL { self.outbox.removeAll() }
            self.url = wsURL
            self.cookieURL = baseURL
            self.deliberateClose = false
            self.open()
        }
    }

    private func open() {
        guard let url else { return }
        // Never leave a previous socket running: the server keeps it in its set and
        // broadcasts to both, so an orphan duplicates every event it delivers.
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        retryScheduled = false
        generation &+= 1
        state = .connecting

        var req = URLRequest(url: url)
        // The auth cookie is not sent automatically on a websocket upgrade, and it
        // has to be looked up against the http(s) URL it was stored for.
        let lookup = cookieURL ?? url
        if let cookies = HTTPCookieStorage.shared.cookies(for: lookup), !cookies.isEmpty {
            for (field, value) in HTTPCookie.requestHeaderFields(with: cookies) {
                req.setValue(value, forHTTPHeaderField: field)
            }
        }
        let task = session.webSocketTask(with: req)
        self.task = task
        task.resume()
        receive()
    }

    func disconnect() {
        onMain {
            self.deliberateClose = true
            self.generation &+= 1
            self.retryScheduled = false
            self.outbox.removeAll()
            self.pingTimer?.invalidate()
            self.pingTimer = nil
            self.task?.cancel(with: .goingAway, reason: nil)
            self.task = nil
            self.state = .idle
        }
    }

    func send(_ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message),
              let text = String(data: data, encoding: .utf8) else { return }
        onMain {
            guard case .open = self.state, let task = self.task else {
                if self.outbox.count >= self.outboxLimit { self.outbox.removeFirst() }
                self.outbox.append(text)
                return
            }
            task.send(.string(text)) { [weak self] error in
                guard let self, error != nil else { return }
                self.onMain {
                    guard self.task === task, !self.deliberateClose else { return }
                    self.outbox.append(text)
                    self.scheduleRetry()
                }
            }
        }
    }

    private func flushOutbox() {
        guard case .open = state, let task, !outbox.isEmpty else { return }
        let queued = outbox
        outbox = []
        for text in queued {
            task.send(.string(text)) { [weak self] error in
                guard let self, error != nil else { return }
                self.onMain {
                    guard self.task === task, !self.deliberateClose else { return }
                    self.outbox.append(text)
                    self.scheduleRetry()
                }
            }
        }
    }

    private func receive() {
        guard let task else { return }
        task.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let message):
                var payload: [String: Any]?
                if case .string(let text) = message, let data = text.data(using: .utf8) {
                    payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
                }
                if case .data(let data) = message {
                    payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
                }
                self.onMain {
                    guard self.task === task, !self.deliberateClose else { return }
                    if self.state != .open { self.markOpen() }
                    if let payload { self.onMessage?(payload) }
                    self.receive()
                }
            case .failure:
                self.onMain {
                    guard self.task === task else { return }
                    self.scheduleRetry()
                }
            }
        }
    }

    /// Backoff the design shows as "next attempt in 8s" rather than a spinner.
    private func scheduleRetry() {
        onMain {
            guard !self.deliberateClose, !self.retryScheduled else { return }
            // An expired session is not an outage. The server rejects the *upgrade*
            // with HTTP 401 (auth.ts), so the socket never opens and close code
            // 4401 — the only auth signal there was — never arrives. Retrying that
            // forever is how a stale token showed up as "Lost the server", counting
            // down every 30s against a server that was answering perfectly.
            if let http = self.task?.response as? HTTPURLResponse,
               http.statusCode == 401 || http.statusCode == 403 {
                self.deliberateClose = true
                self.pingTimer?.invalidate()
                self.pingTimer = nil
                self.task?.cancel(with: .goingAway, reason: nil)
                self.task = nil
                self.state = .failed("unauthorized")
                return
            }
            self.retryScheduled = true
            self.pingTimer?.invalidate()
            self.pingTimer = nil
            self.task?.cancel(with: .goingAway, reason: nil)
            self.task = nil
            self.retry = min(self.retry + 1, 6)
            let delay = min(pow(2.0, Double(self.retry)), 30)
            self.state = .waiting(seconds: Int(delay))
            let scheduledFor = self.generation
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, !self.deliberateClose else { return }
                // A foreground revalidate may already have reconnected us.
                guard self.generation == scheduledFor else { return }
                self.open()
            }
        }
    }

    private func markOpen() {
        state = .open
        retry = 0
        retryScheduled = false
        startPing()
        flushOutbox()
    }

    /// Called when the app comes back to the foreground.
    ///
    /// iOS suspends the process with the socket still nominally connected: our ping
    /// timer does not fire while suspended, the server has long since dropped us,
    /// and `state` still reads `.open`. Everything sent after that went nowhere —
    /// which is exactly what a chat stuck on "working…" and a permission prompt that
    /// never arrives look like from the outside. So do not trust the state: prove it.
    func revalidate() {
        onMain {
            guard !self.deliberateClose, self.url != nil else { return }
            guard case .open = self.state, let task = self.task else {
                // Down, or mid-backoff — the user is here now, so do not make them
                // wait out an exponential delay.
                self.retry = 0
                self.open()
                return
            }
            let checking = self.generation
            task.sendPing { [weak self] error in
                guard error != nil else { return }
                self?.onMain {
                    guard let self, self.generation == checking, !self.deliberateClose else { return }
                    self.retry = 0
                    self.open()
                }
            }
            self.startPing()
        }
    }

    private func startPing() {
        pingTimer?.invalidate()
        pingTimer = Timer.scheduledTimer(withTimeInterval: 25, repeats: true) { [weak self] _ in
            guard let self, let task = self.task else { return }
            task.sendPing { [weak self] error in
                guard let self, error != nil else { return }
                self.onMain {
                    guard self.task === task else { return }
                    self.scheduleRetry()
                }
            }
        }
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }
}

extension WebSocketClient: URLSessionWebSocketDelegate {
    /// Without this the socket was only ever considered open once the *server*
    /// happened to say something — and it never speaks first. Nothing sent `sync`,
    /// so no catch-up ran and the reconnect banner stayed up forever.
    func urlSession(_ session: URLSession,
                    webSocketTask: URLSessionWebSocketTask,
                    didOpenWithProtocol protocol: String?) {
        onMain {
            guard self.task === webSocketTask, !self.deliberateClose else { return }
            self.markOpen()
        }
    }

    func urlSession(_ session: URLSession,
                    webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
                    reason: Data?) {
        onMain {
            guard self.task === webSocketTask, !self.deliberateClose else { return }
            // A rejection belongs only to this socket, never a newer connection.
            if closeCode.rawValue == 4401 {
                self.deliberateClose = true
                self.pingTimer?.invalidate()
                self.pingTimer = nil
                self.task = nil
                self.state = .failed("unauthorized")
                return
            }
            self.scheduleRetry()
        }
    }

    /// A home server on a private network is routinely self-signed. The design
    /// says the certificate is trusted once, per device — this is where that
    /// decision is honoured for the host the user typed themselves.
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

/// Hosts whose certificate the user has accepted once, on this device.
final class TrustStore {
    static let shared = TrustStore()
    private let key = "cc.trustedHosts"

    func isTrusted(host: String) -> Bool {
        (UserDefaults.standard.array(forKey: key) as? [String] ?? []).contains(host)
    }

    func trust(host: String) {
        var hosts = UserDefaults.standard.array(forKey: key) as? [String] ?? []
        guard !hosts.contains(host) else { return }
        hosts.append(host)
        UserDefaults.standard.set(hosts, forKey: key)
    }
}
