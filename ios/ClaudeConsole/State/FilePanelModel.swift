import Foundation
import SwiftUI

/// An open file in the sheet. The sheet is per-chat and opens over the transcript
/// that named the file (§15 Q2), so this model is addressed by the chat above it.
struct OpenFile: Identifiable, Equatable {
    var path: String
    var kind: String
    var content: String?
    var entries: [DirEntry]?
    var size: Int
    var truncated: Bool
    var draft: String
    var dirty: Bool
    var loading: Bool
    var error: String?
    var id: String { path }

    var name: String { (path as NSString).lastPathComponent }
    var editable: Bool { kind != "image" && kind != "binary" && kind != "dir" && !truncated && content != nil }
}

@MainActor
final class FilePanelModel: ObservableObject {
    @Published var open: [OpenFile] = []
    @Published var activePath: String?
    @Published var presented = false
    @Published var editing = false
    @Published var showRaw = false
    @Published var saveState: SaveState = .idle

    enum SaveState: Equatable { case idle, saving, saved }

    var api: (() -> APIClient?)?
    var watch: ((String, Bool) -> Void)?
    /// $HOME on the server, so a leading `~` can be expanded before the request —
    /// tab identity has to match the path the server will report back.
    var serverHome: String?

    var active: OpenFile? {
        guard let activePath else { return open.first }
        return open.first { $0.path == activePath } ?? open.first
    }

    func openFile(_ rawPath: String) {
        // The server expands `~` too, but doing it here keeps tab identity stable.
        let path = expand(rawPath)
        presented = true
        editing = false
        showRaw = false
        if open.contains(where: { $0.path == path }) {
            activePath = path
            return
        }
        let placeholder = OpenFile(path: path, kind: "text", content: nil, entries: nil, size: 0,
                                   truncated: false, draft: "", dirty: false, loading: true, error: nil)
        open.append(placeholder)
        activePath = path
        Task { await load(path: path, firstLoad: true) }
    }

    private func expand(_ path: String) -> String {
        guard let home = serverHome, !home.isEmpty else { return path }
        if path == "~" { return home }
        if path.hasPrefix("~/") { return home + path.dropFirst(1) }
        return path
    }

    /// `firstLoad` is what stops the watcher refcount from leaking: the server
    /// increments on every `file.watch` and `close` only ever decrements once, so
    /// re-watching on each refresh left chokidar watchers alive for the socket's
    /// whole life and marched towards the 64-watcher cap.
    func load(path: String, firstLoad: Bool = false) async {
        guard let client = api?() else { return }
        do {
            let payload = try await client.file(path: path)
            // The server resolves symlinks and `~`; re-key the tab on the canonical
            // path it reports, or `file.changed` (which carries that path) can never
            // match this tab and live refresh silently never happens.
            let canonical = payload.path
            if canonical != path {
                if open.contains(where: { $0.path == canonical }) {
                    open.removeAll { $0.path == path }
                    activePath = canonical
                    return
                }
                update(path) { $0.path = canonical }
                if activePath == path { activePath = canonical }
            }
            update(canonical) { file in
                file.kind = payload.kind
                file.content = payload.content
                file.entries = payload.entries
                file.size = payload.size
                file.truncated = payload.truncated
                file.draft = file.dirty ? file.draft : (payload.content ?? "")
                file.loading = false
                file.error = nil
            }
            if firstLoad { watch?(canonical, true) }
        } catch {
            update(path) { file in
                file.loading = false
                file.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    /// In-place navigation for folders — the old tab bows out once the new one is live.
    func navigate(from path: String, to next: String) {
        close(path)
        openFile(next)
    }

    func close(_ path: String) {
        watch?(path, false)
        open.removeAll { $0.path == path }
        if activePath == path { activePath = open.last?.path }
        if open.isEmpty { presented = false }
    }

    func setDraft(_ text: String, for path: String) {
        update(path) { file in
            file.draft = text
            file.dirty = text != (file.content ?? "")
        }
    }

    /// Watching pauses while a draft is dirty, so the agent's writes cannot
    /// overwrite what is on screen; it resumes on save or discard.
    func handleChange(path: String) {
        guard let file = open.first(where: { $0.path == path }), !file.dirty else { return }
        Task { await load(path: path) }
    }

    func save(_ path: String) async {
        guard let client = api?(), let file = open.first(where: { $0.path == path }) else { return }
        saveState = .saving
        do {
            _ = try await client.saveFile(path: path, content: file.draft)
            update(path) { updated in
                updated.content = updated.draft
                updated.dirty = false
                updated.error = nil
            }
            saveState = .saved
            try? await Task.sleep(nanoseconds: 900_000_000)
            saveState = .idle
        } catch {
            update(path) { $0.error = (error as? APIError)?.errorDescription ?? error.localizedDescription }
            saveState = .idle
        }
    }

    func discard(_ path: String) {
        update(path) { file in
            file.draft = file.content ?? ""
            file.dirty = false
        }
        editing = false
    }

    private func update(_ path: String, _ mutate: (inout OpenFile) -> Void) {
        guard let index = open.firstIndex(where: { $0.path == path }) else { return }
        mutate(&open[index])
    }
}

enum ByteFormat {
    static func short(_ bytes: Int) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return String(format: "%.1f KB", Double(bytes) / 1024) }
        return String(format: "%.1f MB", Double(bytes) / 1_048_576)
    }
}
