import Foundation
import SwiftUI

/// One open chat. Mirrors the web console's store semantics exactly, because the
/// event stream is the same stream — see docs/DEVELOPMENT.md:
///
///  · the SDK emits one `assistant` event per content block, all sharing one
///    message id, so blocks are counted per id (`blockSeen`) and never keyed by
///    the index inside a single event;
///  · subagent traffic carries `parent_tool_use_id` and must never reach the
///    top-level transcript — it only bumps the counter on its parent Task card;
///  · `lastSeq` is the replay cursor: every persisted message carries `_seq`
///    (live) or `id` (replay), and reconnecting asks for everything after it.
@MainActor
final class ChatSession: ObservableObject, Identifiable {
    let chatId: String
    @Published var cwd: String
    @Published var title: String
    @Published var titleLocked = false
    @Published var sessionId: String?

    @Published var items: [ChatItem] = []
    @Published var searchTarget: String?
    /// The streaming buffer. Settled blocks are static; only this one moves.
    @Published var live = ""
    @Published var thinkingLive = false
    @Published var running = false
    @Published var replaying = false
    @Published var perms: [PermissionRequest] = []
    @Published var costUSD: Double = 0
    @Published var model: String?
    @Published var permMode: String = "default"
    @Published var effort: String = ""
    @Published var error: String?
    @Published var notice: String?
    @Published var commands: [SlashCommand] = []
    @Published var models: [ModelOption] = []
    @Published var startedAt = Date()

    private var blockSeen: [String: Int] = [:]
    private(set) var lastSeq = 0
    private var turnStarted: Date?

    nonisolated var id: String { chatId }

    init(chatId: String, cwd: String, title: String) {
        self.chatId = chatId
        self.cwd = cwd
        self.title = title
    }

    // MARK: - Dispatch

    /// Handles live WS messages and replayed DB events — they are the same shapes.
    func dispatch(_ m: [String: Any]) {
        // `_seq` (live) and `id` (replayed) are the same counter — the events-table
        // row id (engine.ts attaches the row id before broadcasting). So anything at
        // or below the cursor has already been applied, and re-applying it after a
        // reconnect is what duplicated assistant text and tool cards.
        if let seq = m["_seq"] as? Int ?? m["id"] as? Int {
            guard seq > lastSeq else { return }
            lastSeq = seq
        }

        switch m["type"] as? String ?? "" {
        case "chat.started":
            sessionId = m["sessionId"] as? String
            error = nil

        case "chat.event":
            if let event = m["event"] as? [String: Any] { handle(event: event) }

        case "chat.user_message":
            let text = m["text"] as? String ?? ""
            // replayed user message — skip if we already added it optimistically
            let duplicate = items.suffix(6).contains { if case .user(_, let t, _) = $0 { return t == text } else { return false } }
            if !duplicate {
                items.append(.user(id: "um\(m["id"] as? Int ?? items.count)", text: text, queued: false))
                running = true
            }

        case "chat.permission_request":
            var request = Self.permission(from: m)
            request.cwd = cwd    // engine.ts omits it; this chat's directory is it
            if !perms.contains(where: { $0.requestId == request.requestId }) { perms.append(request) }

        case "chat.permission_cancelled", "chat.permission_resolved":
            let id = m["requestId"] as? String
            perms.removeAll { $0.requestId == id }

        case "chat.stalled":
            notice = m["error"] as? String

        case "chat.resent":
            // A stale resume ate the last message; the fresh session is answering it.
            running = true
            error = nil

        case "chat.fallback":
            // The API fallback's lifecycle (started from the web console). Its answer
            // arrives as ordinary chat.events; this only keeps the run state honest.
            switch m["status"] as? String {
            case "started":
                running = true
                error = nil
                notice = nil
            case "failed":
                running = false
                live = ""
                error = "API fallback failed: \(m["error"] as? String ?? "unknown error")"
            case "stopped":
                running = false
                live = ""
                notice = m["error"] as? String
            default:
                break
            }

        case "chat.error":
            let text = m["error"] as? String ?? ""
            // Process-lifecycle deaths are self-healing: a soft notice, never a red crash.
            if Self.recoverable.contains(where: { text.range(of: $0, options: .caseInsensitive) != nil }) {
                notice = "The session process ended — it restarts automatically; just keep chatting."
            } else {
                error = text
            }
            running = false

        case "chat.closed":
            running = false

        case "error":
            // ws.ts answers any failed client message with this. Swallowing it left
            // Stop spinning forever on a chat whose engine session had already died.
            error = m["error"] as? String
            running = false

        case "chat.meta":
            if let raw = m["commands"] as? [[String: Any]] { commands = Self.decode([SlashCommand].self, raw) ?? [] }
            if let raw = m["models"] as? [[String: Any]] { models = Self.decode([ModelOption].self, raw) ?? [] }
            // Only effort. `chat.meta` is persisted, so a replay carries the values
            // from the ORIGINAL spawn — taking model and permission mode from it
            // reverted every later change each time the chat was reopened.
            if let settings = m["settings"] as? [String: Any] {
                effort = settings["effort"] as? String ?? effort
            }

        case "chat.effort":
            effort = m["effort"] as? String ?? effort

        default:
            break
        }
    }

    private static let recoverable = ["exited with code", "process ended", "only prompt commands", "No conversation found"]

    private static func decode<T: Decodable>(_ type: T.Type, _ raw: Any) -> T? {
        guard let data = try? JSONSerialization.data(withJSONObject: raw) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    private static func permission(from m: [String: Any]) -> PermissionRequest {
        let tool = m["toolName"] as? String ?? "Tool"
        let input = m["input"] as? [String: Any] ?? [:]
        let suggestions = m["suggestions"] as? [[String: Any]] ?? []
        let rule = suggestions.first.flatMap { suggestion -> String? in
            if let rules = suggestion["rules"] as? [[String: Any]], let first = rules.first {
                let toolName = first["toolName"] as? String ?? tool
                if let content = first["ruleContent"] as? String { return "\(toolName)(\(content))" }
                return toolName
            }
            return suggestion["description"] as? String
        }
        return PermissionRequest(
            requestId: m["requestId"] as? String ?? UUID().uuidString,
            toolName: tool,
            title: ToolPresentation.permissionTitle(tool: tool),
            command: ToolPresentation.target(tool: tool, input: input, fallback: tool),
            detail: ToolPresentation.permissionDetail(tool: tool, input: input),
            cwd: nil,   // the engine does not send one — filled in by the caller
            suggestionRule: rule,
            arrivedAt: Date(),
            argumentsPreview: ToolPresentation.prettyInput(input),
            questions: tool == "AskUserQuestion" ? AskQuestion.list(from: input) : []
        )
    }

    // MARK: - SDK events

    private func handle(event e: [String: Any]) {
        let parentTool = e["parent_tool_use_id"] as? String
        let type = e["type"] as? String ?? ""

        if type == "stream_event" {
            // subagent deltas must never touch the top-level live buffer
            guard parentTool == nil, let inner = e["event"] as? [String: Any] else { return }
            let innerType = inner["type"] as? String
            if innerType == "content_block_delta",
               let delta = inner["delta"] as? [String: Any],
               delta["type"] as? String == "text_delta",
               let text = delta["text"] as? String {
                live += text
                thinkingLive = false
                notice = nil
            } else if innerType == "content_block_start",
                      let block = inner["content_block"] as? [String: Any] {
                thinkingLive = (block["type"] as? String) == "thinking"
            }
            return
        }

        // nested subagent event → bump the counter on its Task card, nothing more
        if let parentTool, type == "assistant" || type == "user" {
            bumpSubagent(toolUseId: parentTool)
            return
        }

        switch type {
        case "assistant": handleAssistant(e)
        case "user": handleUser(e)
        case "result": handleResult(e)
        default: break
        }
    }

    private func handleAssistant(_ e: [String: Any]) {
        let message = e["message"] as? [String: Any] ?? [:]
        let msgId = message["id"] as? String ?? UUID().uuidString
        let content = message["content"] as? [[String: Any]] ?? []
        let start = blockSeen[msgId] ?? 0

        for (offset, block) in content.enumerated() {
            let key = "\(msgId):\(start + offset)"
            switch block["type"] as? String {
            case "text":
                if let text = block["text"] as? String, !text.isEmpty {
                    items.append(.assistant(id: key, text: text))
                }
            case "thinking":
                if let text = block["thinking"] as? String, !text.isEmpty {
                    items.append(.thinking(id: key, text: text))
                }
            case "tool_use":
                let toolUseId = block["id"] as? String ?? key
                guard !items.contains(where: { if case .tool(let call) = $0 { return call.toolUseId == toolUseId } else { return false } }) else { break }
                let name = block["name"] as? String ?? "Tool"
                let input = block["input"] as? [String: Any] ?? [:]
                items.append(.tool(ToolCall(
                    id: key,
                    toolUseId: toolUseId,
                    name: name,
                    input: ToolPresentation.flatten(input),
                    target: ToolPresentation.target(tool: name, input: input, fallback: ""),
                    result: nil,
                    isError: false,
                    done: false,
                    subCount: 0
                )))
            default:
                break
            }
        }

        if let realModel = message["model"] as? String, realModel != "<synthetic>" { model = realModel }
        blockSeen[msgId] = start + content.count
        live = ""
        thinkingLive = false
        notice = nil
    }

    private func handleUser(_ e: [String: Any]) {
        unqueue()
        let message = e["message"] as? [String: Any] ?? [:]

        // local command output (/cost, /context, …) arrives as a plain string
        if let text = message["content"] as? String {
            if let range = text.range(of: "<local-command-stdout>"),
               let end = text.range(of: "</local-command-stdout>") {
                let out = String(text[range.upperBound..<end.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
                if !out.isEmpty { items.append(.assistant(id: "lc\(items.count)", text: "```\n\(out)\n```")) }
            } else if text.hasPrefix("<") {
                items.append(.harness(id: "h\(items.count)", text: text))
            }
            return
        }

        guard let content = message["content"] as? [[String: Any]] else { return }
        for block in content {
            switch block["type"] as? String {
            case "tool_result":
                let toolUseId = block["tool_use_id"] as? String ?? ""
                let isError = block["is_error"] as? Bool ?? false
                let rendered = ToolPresentation.renderResult(block["content"])
                update(toolUseId: toolUseId) { call in
                    call.done = true
                    call.isError = isError
                    call.result = rendered
                }
            case "text":
                if let text = block["text"] as? String, text.hasPrefix("<") {
                    items.append(.harness(id: "h\(items.count)", text: text))
                }
            default:
                break
            }
        }
    }

    private func handleResult(_ e: [String: Any]) {
        unqueue()
        running = false
        live = ""
        thinkingLive = false
        perms.removeAll()
        let cost = e["total_cost_usd"] as? Double ?? 0
        costUSD += cost
        let duration = (e["duration_ms"] as? Double).map { $0 / 1000 } ?? Date().timeIntervalSince(turnStarted ?? Date())
        items.append(.turnFooter(id: "tf\(items.count)-\(Int(costUSD * 10000))", seconds: duration, cost: cost))
        // A successful turn clears whatever notice was standing, so "turn ended:
        // error_max_turns" cannot outlive the turn that fixed it.
        let subtype = e["subtype"] as? String
        notice = (subtype != nil && subtype != "success") ? "turn ended: \(subtype!)" : nil
        turnStarted = nil
    }

    // MARK: - Local mutations

    /// A message typed mid-turn is queued, not sent — the bubble says so.
    func addLocalUserMessage(_ text: String) {
        items.append(.user(id: "u\(Date().timeIntervalSince1970)", text: text, queued: running))
        if !titleLocked, items.filter({ if case .user = $0 { return true } else { return false } }).count == 1 {
            title = String(text.prefix(42))
        }
        titleLocked = true
        running = true
        turnStarted = Date()
        error = nil
        notice = nil
    }

    func markReplaying(_ value: Bool) { replaying = value }

    /// Build the transcript from ~/.claude's own session file. Same shapes as the
    /// web console's fallback: one entry per line, each with a content array.
    func hydrate(fromTranscript entries: [[String: Any]]) {
        var built: [ChatItem] = []
        for entry in entries {
            let uuid = entry["uuid"] as? String ?? UUID().uuidString
            let synthetic = entry["synthetic"] as? Bool ?? false
            let isUser = (entry["type"] as? String) == "user"
            let content = entry["content"] as? [[String: Any]] ?? []
            for (index, block) in content.enumerated() {
                let key = "\(uuid):\(index)"
                switch block["type"] as? String {
                case "text":
                    guard let text = block["text"] as? String, !text.isEmpty else { break }
                    if synthetic { built.append(.harness(id: key, text: text)) }
                    else if isUser { built.append(.user(id: key, text: text, queued: false)) }
                    else { built.append(.assistant(id: key, text: text)) }
                case "thinking":
                    if let text = block["thinking"] as? String, !text.isEmpty {
                        built.append(.thinking(id: key, text: text))
                    }
                case "tool_use":
                    let name = block["name"] as? String ?? "Tool"
                    let input = block["input"] as? [String: Any] ?? [:]
                    built.append(.tool(ToolCall(
                        id: key,
                        toolUseId: block["id"] as? String ?? key,
                        name: name,
                        input: ToolPresentation.flatten(input),
                        target: ToolPresentation.target(tool: name, input: input, fallback: ""),
                        result: nil, isError: false, done: true, subCount: 0
                    )))
                default:
                    break
                }
            }
        }
        if !built.isEmpty {
            items = built
            notice = nil
        }
    }

    func resetCursor() { lastSeq = 0 }

    private func unqueue() {
        for (index, item) in items.enumerated() {
            if case .user(let id, let text, true) = item {
                items[index] = .user(id: id, text: text, queued: false)
            }
        }
    }

    private func update(toolUseId: String, _ mutate: (inout ToolCall) -> Void) {
        for (index, item) in items.enumerated() {
            if case .tool(var call) = item, call.toolUseId == toolUseId {
                mutate(&call)
                items[index] = .tool(call)
                return
            }
        }
    }

    private func bumpSubagent(toolUseId: String) {
        update(toolUseId: toolUseId) { $0.subCount += 1 }
    }
}
