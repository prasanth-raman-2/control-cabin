import Foundation

/// Tool calls are the bulk of a transcript, so their one-line form carries the
/// weight: tool name plus the thing it acted on. Everything here is derived
/// client-side from the tool name and its input (handoff assumption 06).
enum ToolPresentation {
    static func flatten(_ input: [String: Any]) -> [String: String] {
        var out: [String: String] = [:]
        for (key, value) in input {
            if let string = value as? String { out[key] = string }
            else if let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
                    let text = String(data: data, encoding: .utf8) { out[key] = text }
            else { out[key] = String(describing: value) }
        }
        return out
    }

    /// `mcp__firecrawl__scrape` is a wire name, not something to show a person.
    static func displayName(_ tool: String) -> String {
        guard tool.hasPrefix("mcp__") else { return tool }
        let parts = tool.dropFirst(5).components(separatedBy: "__")
        guard parts.count >= 2 else { return tool }
        return "\(parts[1]) (\(parts[0]))"
    }

    /// The one line a collapsed card shows next to the tool name.
    static func target(tool: String, input: [String: Any], fallback: String) -> String {
        let string = { (key: String) -> String? in input[key] as? String }
        switch tool {
        case "Read", "Write", "NotebookEdit":
            return shorten(string("file_path") ?? string("notebook_path") ?? fallback)
        case "Edit", "MultiEdit":
            return shorten(string("file_path") ?? fallback)
        case "Bash", "BashOutput":
            return string("command") ?? fallback
        case "Grep":
            let pattern = string("pattern").map { "\"\($0)\"" } ?? ""
            let path = string("path").map { " · " + shorten($0) } ?? ""
            return pattern + path
        case "Glob":
            return string("pattern") ?? fallback
        case "WebFetch", "WebSearch":
            return string("url") ?? string("query") ?? fallback
        case "Task", "Agent":
            return string("description") ?? fallback
        case "AskUserQuestion":
            // The raw input is a nested block of questions and options — as JSON
            // it is a wall of text describing a form. The headers say what it is.
            let headers = (input["questions"] as? [[String: Any]] ?? []).enumerated().map { index, q in
                (q["header"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Question \(index + 1)"
            }
            return headers.isEmpty ? fallback : headers.joined(separator: " · ")
        case "TodoWrite":
            return "todo list"
        default:
            return string("file_path").map(shorten) ?? string("command") ?? string("description") ?? fallback
        }
    }

    /// Home-relative paths, the way every other surface writes them.
    /// Byte counts in the shape the rest of the app uses (file sizes, held output).
    static func bytes(_ count: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(count), countStyle: .file)
    }

    static func shorten(_ path: String) -> String {
        guard let home = ConsoleDefaults.serverHome, !home.isEmpty else { return path }
        return path.hasPrefix(home) ? "~" + path.dropFirst(home.count) : path
    }

    /// Pretty-printed tool input, capped — the permission card shows this so the
    /// user can see the whole of what they are approving, not just its target.
    static func prettyInput(_ input: [String: Any]) -> String? {
        guard !input.isEmpty else { return nil }
        let text: String
        if let data = try? JSONSerialization.data(withJSONObject: input, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]),
           let json = String(data: data, encoding: .utf8) {
            text = json
        } else {
            text = input.sorted { $0.key < $1.key }.map { "\($0.key): \($0.value)" }.joined(separator: "\n")
        }
        return text.count > 2000 ? String(text.prefix(2000)) + "\n… (truncated)" : text
    }

    static func renderResult(_ content: Any?) -> String {
        if let text = content as? String { return text }
        if let blocks = content as? [[String: Any]] {
            return blocks.map { block in
                if block["type"] as? String == "text" { return block["text"] as? String ?? "" }
                return "[\(block["type"] as? String ?? "block")]"
            }.joined(separator: "\n")
        }
        if let content, let data = try? JSONSerialization.data(withJSONObject: content, options: [.prettyPrinted, .fragmentsAllowed]) {
            return String(data: data, encoding: .utf8) ?? ""
        }
        return ""
    }

    // MARK: Permission copy
    //
    // The command is the largest, highest-contrast thing on the permission card,
    // so these strings are deliberately plain: what it will do, then what to.

    static func permissionTitle(tool: String) -> String {
        switch tool {
        case "Bash": return "Run a shell command"
        case "Write": return "Write a file"
        case "Edit", "MultiEdit": return "Edit a file"
        case "Read": return "Read a file"
        case "WebFetch": return "Fetch a web page"
        case "WebSearch": return "Search the web"
        case "Task", "Agent": return "Run a subagent"
        default: return "Use \(tool)"
        }
    }

    /// The consequence line — "deletes 214 files · not recoverable" in the design.
    static func permissionDetail(tool: String, input: [String: Any]) -> String? {
        guard tool == "Bash", let command = input["command"] as? String else { return nil }
        let lowered = command.lowercased()
        if lowered.contains("rm -rf") || lowered.contains("rm -fr") {
            return "deletes files · not recoverable"
        }
        if lowered.hasPrefix("git push") { return "publishes to a remote" }
        if lowered.contains("curl") || lowered.contains("wget") { return "reaches the network" }
        return nil
    }
}

/// Small process-wide facts the presentation layer needs but should not own.
enum ConsoleDefaults {
    static var serverHome: String?

    /// What the connect screen starts with when this device has never connected.
    /// The last host you actually used always wins over it.
    ///
    /// This is an operator setting, not a product one: a private-network address
    /// belongs to one person's network. Set `CCDefaultServerAddress` in Info.plist
    /// to prefill it for your own builds; without it the field starts empty and
    /// shows its placeholder.
    static let defaultServerAddress: String = {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "CCDefaultServerAddress") as? String,
           !configured.isEmpty {
            return configured
        }
        return ""
    }()
}

/// The web console never shows a raw API value where a person can read a word:
/// "manual (ask)", not `default`; "bypass", not `bypassPermissions`.
enum PermissionModeLabel {
    static let all = ["default", "acceptEdits", "plan", "dontAsk", "delegate", "bypassPermissions"]

    static func pretty(_ mode: String) -> String {
        switch mode {
        case "default": return "manual (ask)"
        case "acceptEdits": return "auto-edits"
        case "dontAsk": return "auto (no asking)"
        case "plan": return "plan mode"
        case "delegate": return "delegate"
        case "bypassPermissions": return "bypass"
        default: return mode
        }
    }
}

/// Model ids are wire values too — `claude-opus-5-20260101` is not a label.
enum ModelLabel {
    static let choices = ["claude-opus-5-5", "claude-fable-5-2", "opus", "opus[1m]", "fable", "sonnet", "haiku"]

    static func pretty(_ value: String?) -> String {
        guard let value, !value.isEmpty else { return "from settings.json" }
        var text = value
        for prefix in ["claude-", "anthropic."] where text.hasPrefix(prefix) {
            text = String(text.dropFirst(prefix.count))
        }
        // drop a trailing date stamp: opus-5-20260101 → opus-5
        text = text.replacingOccurrences(of: "-2[0-9]{7}$", with: "", options: .regularExpression)
        let oneMillion = text.contains("[1m]")
        text = text.replacingOccurrences(of: "[1m]", with: "")
        text = text.replacingOccurrences(of: "(?<=[0-9])-(?=[0-9])", with: ".", options: .regularExpression)
        text = text.replacingOccurrences(of: "-", with: " ").trimmingCharacters(in: .whitespaces)
        return oneMillion ? "\(text) · 1M" : text
    }
}
