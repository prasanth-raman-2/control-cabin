import Foundation
import SwiftUI

/// Terminal state. Deliberately not per-chat: the permanent tmux session outlives
/// every chat (§4.2), so nesting it inside one would misrepresent its lifetime.
///
/// The bytes are kept raw. tmux and the claude TUI are cursor-addressable
/// full-screen programs — stripping their escape sequences threw away the very
/// thing that positions the text — so the emulator gets the stream untouched.
@MainActor
final class TerminalModel: ObservableObject {
    @Published var sessions: [TerminalSession] = []
    @Published var activeId: String?
    @Published var fontSize: Double = UserDefaults.standard.double(forKey: "cc.term.size") == 0 ? 13 : UserDefaults.standard.double(forKey: "cc.term.size")
    @Published var reattaching = false
    /// Bumped whenever new bytes arrive, so the view knows to drain them.
    @Published var tick = 0

    var send: (([String: Any]) -> Void)?

    /// Bytes that have arrived but not yet been handed to the emulator, per pty.
    private var pending: [String: [UInt8]] = [:]
    /// Sessions the user has scrolled back in. Their bytes wait rather than
    /// dragging the viewport to the bottom mid-read.
    private var holding: Set<String> = []

    /// A backgrounded tab can queue output for hours. This is roughly a screenful
    /// of dense scrollback — enough that switching back looks continuous, bounded
    /// enough that a `yes` left running cannot exhaust memory.
    private static let maxPending = 512 * 1024

    var active: TerminalSession? {
        guard let activeId else { return nil }
        return sessions.first { $0.id == activeId }
    }

    func open(mode: PtyMode, cwd: String? = nil, resume: String? = nil) {
        let ptyId = "t\(Int(Date().timeIntervalSince1970 * 1000))-\(sessions.count)"
        var session = TerminalSession(id: ptyId, mode: mode, title: mode.label)
        // Kept so re-attaching after a dropped socket lands in the same directory
        // and the same resumed chat, instead of silently falling back to $HOME.
        session.cwd = cwd
        session.resume = resume
        if mode == .main { session.title = "claude" }
        sessions.append(session)
        activeId = ptyId
        reattaching = mode == .main
        // Real geometry is sent the moment the emulator reports its size; these are
        // only what the pty starts with.
        var message: [String: Any] = ["type": "pty.open", "ptyId": ptyId, "mode": mode.rawValue, "cols": 80, "rows": 24]
        if let cwd { message["cwd"] = cwd }
        if let resume { message["resume"] = resume }
        send?(message)
    }

    func input(_ text: String, to ptyId: String? = nil) {
        guard let target = ptyId ?? activeId else { return }
        send?(["type": "pty.input", "ptyId": target, "data": Data(text.utf8).base64EncodedString()])
    }

    func input(bytes: ArraySlice<UInt8>, to ptyId: String) {
        send?(["type": "pty.input", "ptyId": ptyId, "data": Data(bytes).base64EncodedString()])
    }

    /// The emulator knows how many columns and rows actually fit on this screen;
    /// without telling the pty, tmux keeps drawing an 80x24 layout into a phone.
    func resize(ptyId: String, cols: Int, rows: Int) {
        guard cols > 0, rows > 0 else { return }
        guard let index = sessions.firstIndex(where: { $0.id == ptyId }) else { return }
        if sessions[index].cols == cols && sessions[index].rows == rows { return }
        sessions[index].cols = cols
        sessions[index].rows = rows
        send?(["type": "pty.resize", "ptyId": ptyId, "cols": cols, "rows": rows])
    }

    func setFontSize(_ size: Double) {
        fontSize = min(22, max(9, size))
        UserDefaults.standard.set(fontSize, forKey: "cc.term.size")
    }

    /// Detach leaves tmux running; close ends a plain PTY. Never both called "close".
    func detach(_ id: String) {
        send?(["type": "pty.close", "ptyId": id])
        sessions.removeAll { $0.id == id }
        pending[id] = nil
        holding.remove(id)
        TerminalViewCache.shared.drop(id)
        if activeId == id { activeId = sessions.first?.id }
    }

    /// A dropped socket takes every pty with it — only the tmux session behind
    /// the `main` pty survives, and even that needs re-attaching.
    func socketReconnected() {
        guard !sessions.isEmpty else { return }
        for index in sessions.indices where sessions[index].alive {
            sessions[index].alive = false
            sessions[index].exitCode = nil
        }
    }

    /// Re-attach a dead session in place, keeping its place in the tab strip.
    func reattach(_ id: String) {
        guard let index = sessions.firstIndex(where: { $0.id == id }) else { return }
        let previous = sessions[index]
        sessions.remove(at: index)
        TerminalViewCache.shared.drop(id)
        pending[id] = nil
        holding.remove(id)
        open(mode: previous.mode, cwd: previous.cwd, resume: previous.resume)
    }

    func handle(_ m: [String: Any]) {
        guard let ptyId = m["ptyId"] as? String,
              let index = sessions.firstIndex(where: { $0.id == ptyId }) else { return }
        switch m["type"] as? String {
        case "pty.data":
            guard let encoded = m["data"] as? String, let data = Data(base64Encoded: encoded) else { return }
            pending[ptyId, default: []].append(contentsOf: data)
            if let queued = pending[ptyId], queued.count > Self.maxPending {
                pending[ptyId] = Array(queued.suffix(Self.maxPending))
            }
            sessions[index].receivedBytes += data.count
            reattaching = false
            tick &+= 1
        case "pty.exit":
            sessions[index].alive = false
            sessions[index].exitCode = m["code"] as? Int
        default:
            break
        }
    }

    /// Design-review seeding only (see DemoData) — pushes bytes as if the pty
    /// had sent them, so the emulator has something to render without a server.
    func seed(_ ptyId: String, text: String) {
        pending[ptyId, default: []].append(contentsOf: Array(text.utf8))
        if let index = sessions.firstIndex(where: { $0.id == ptyId }) {
            sessions[index].receivedBytes += text.utf8.count
        }
        tick &+= 1
    }

    /// Hand over everything that has arrived since the last call.
    func drain(_ ptyId: String) -> [UInt8] {
        defer { pending[ptyId] = [] }
        return pending[ptyId] ?? []
    }

    /// Pause or resume feeding a session's emulator.
    ///
    /// SwiftTerm scrolls to the bottom on every newline unless `Terminal.userScrolling`
    /// is set, and nothing in 1.10.0 ever sets it — not even its own scroll methods.
    /// So the way to hold a position is to stop feeding, not to ask it to stay.
    func holdOutput(_ ptyId: String, _ hold: Bool) {
        let changed = hold ? holding.insert(ptyId).inserted : holding.remove(ptyId) != nil
        if changed { objectWillChange.send() }
    }

    func isHolding(_ ptyId: String) -> Bool { holding.contains(ptyId) }

    /// How much is waiting behind a hold — the scroll bar shows this so a paused
    /// terminal never looks like a hung one.
    func heldBytes(_ ptyId: String) -> Int { holding.contains(ptyId) ? (pending[ptyId]?.count ?? 0) : 0 }
}

/// The emulator views outlive SwiftUI's diffing: a tab switch must not wipe the
/// scrollback of a session that is still running on the server.
@MainActor
final class TerminalViewCache {
    static let shared = TerminalViewCache()
    private var views: [String: AnyObject] = [:]

    func view(for id: String, make: () -> AnyObject) -> AnyObject {
        if let existing = views[id] { return existing }
        let created = make()
        views[id] = created
        return created
    }

    /// The live emulator for a session, if one has been made — used to scroll it
    /// and to put the keyboard away.
    func existing(_ id: String) -> AnyObject? { views[id] }

    func drop(_ id: String) { views[id] = nil }
}

/// What the scroll controls should do for this session.
enum TerminalScroll {
    case pageUp
    case pageDown
    case top
    case bottom
}

/// The keys a soft keyboard does not have. Every one is 44pt in the bar.
enum TerminalKey: String, CaseIterable, Identifiable {
    case esc, tab, ctrlC, ctrlD, ctrlR, ctrlL, ctrlZ, up, down, left, right, shiftTab, home, end

    var id: String { rawValue }

    var label: String {
        switch self {
        case .esc: return "esc"
        case .tab: return "tab"
        case .ctrlC: return "^C"
        case .ctrlD: return "^D"
        case .ctrlR: return "^R"
        case .ctrlL: return "^L"
        case .ctrlZ: return "^Z"
        case .up: return "↑"
        case .down: return "↓"
        case .left: return "←"
        case .right: return "→"
        case .shiftTab: return "⇧⇥"
        case .home: return "home"
        case .end: return "end"
        }
    }

    var bytes: String {
        switch self {
        case .esc: return "\u{1B}"
        case .tab: return "\t"
        case .ctrlC: return "\u{03}"
        case .ctrlD: return "\u{04}"
        case .ctrlR: return "\u{12}"
        case .ctrlL: return "\u{0C}"
        case .ctrlZ: return "\u{1A}"
        case .up: return "\u{1B}[A"
        case .down: return "\u{1B}[B"
        case .left: return "\u{1B}[D"
        case .right: return "\u{1B}[C"
        case .shiftTab: return "\u{1B}[Z"
        case .home: return "\u{1B}[H"
        case .end: return "\u{1B}[F"
        }
    }

    var accessibilityName: String {
        switch self {
        case .esc: return "Escape"
        case .tab: return "Tab"
        case .ctrlC: return "Interrupt, control C"
        case .ctrlD: return "End of file, control D"
        case .ctrlR: return "Reverse search, control R"
        case .ctrlL: return "Clear, control L"
        case .ctrlZ: return "Suspend, control Z"
        case .up: return "Up arrow"
        case .down: return "Down arrow"
        case .left: return "Left arrow"
        case .right: return "Right arrow"
        case .shiftTab: return "Shift tab"
        case .home: return "Home"
        case .end: return "End"
        }
    }
}
