import SwiftUI

/// G1 · the config center as a navigable list rather than desktop tabs. The save
/// bar spans the whole centre because one edit session can touch several scopes.
struct ConfigCenterView: View {
    @EnvironmentObject var model: ConsoleModel
    @State private var scopes: [ConfigScope] = []
    @State private var loading = true

    var body: some View {
        VStack(spacing: 0) {
            List {
                Section {
                    ForEach(scopes) { scope in
                        if scope.id == "user" || projectDir != nil {
                            NavigationLink {
                                ScopedEditorView(scope: scope, dir: scope.id == "user" ? nil : projectDir)
                            } label: { row(scope) }
                        } else {
                            row(scope).opacity(0.5)
                        }
                    }
                } header: { SectionLabel("settings.json") } footer: {
                    if let dir = projectDir {
                        Menu {
                            ForEach(model.projects.compactMap(\.path), id: \.self) { path in
                                Button(ToolPresentation.shorten(path)) { chosenDir = path }
                            }
                        } label: {
                            Text("Project scope: \(ToolPresentation.shorten(dir)) — change")
                                .font(Typo.meta).foregroundStyle(Palette.accentInk)
                        }
                    } else {
                        Text("Open a chat, or add a project, to edit project-scoped settings.")
                            .font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                }
                .listRowBackground(Palette.card)

                Section {
                    NavigationLink { ClaudeMarkdownList(dir: projectDir) } label: {
                        listRow("CLAUDE.md", nil)
                    }
                    NavigationLink { ConfigListView(kind: "skills", title: "Skills") } label: {
                        listRow("Skills", counts["skills"])
                    }
                    NavigationLink { ConfigListView(kind: "agents", title: "Agents") } label: {
                        listRow("Agents", counts["agents"])
                    }
                    NavigationLink { ConfigListView(kind: "mcp", title: "MCP servers") } label: {
                        listRow("MCP servers", counts["mcp"])
                    }
                } header: { SectionLabel("Instructions & extensions") }
                .listRowBackground(Palette.card)
            }
            .scrollContentBackground(.hidden)
            .overlay { if loading { ProgressView().tint(Palette.primary) } }

        }
        .background(Palette.ground)
        .navigationTitle("Config")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: model.configVersion) { await load() }
    }

    @State private var counts: [String: Int] = [:]
    @State private var chosenDir: String?

    private func listRow(_ title: String, _ count: Int?) -> some View {
        HStack {
            Text(title).font(Typo.body)
            Spacer()
            if let count {
                Text("\(count)").font(Typo.mono(12)).foregroundStyle(Palette.muted)
            }
        }
        .frame(minHeight: 48)
    }

    private func row(_ scope: ConfigScope) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(scope.title).font(Typo.body)
                if scope.dirty {
                    Circle().fill(Palette.highlight).frame(width: 6, height: 6)
                }
            }
            Text(scope.detail).font(Typo.mono(11)).foregroundStyle(Palette.muted).lineLimit(1)
        }
        .frame(minHeight: 48)
    }

    private func load() async {
        // Project and local scopes live in a project directory, not under ~/.claude.
        // Building all three from $HOME is what made "Project" edit the user file.
        let dir = projectDir
        scopes = [
            ConfigScope(id: "user", title: "User", path: "", detail: "~/.claude/settings.json", dirty: false),
            ConfigScope(id: "project", title: "Project", path: dir ?? "", detail: dir.map { "\(ToolPresentation.shorten($0))/.claude/settings.json" } ?? "pick a project first", dirty: false),
            ConfigScope(id: "local", title: "Local", path: dir ?? "", detail: dir.map { "\(ToolPresentation.shorten($0))/.claude/settings.local.json" } ?? "pick a project first", dirty: false),
        ]
        loading = false
        for kind in ["skills", "agents", "mcp"] {
            counts[kind] = (try? await model.api.configList(kind))?.count
        }
    }

    /// Which project the scoped editors act on: the open chat's directory, else
    /// the most recent project the server knows about.
    private var projectDir: String? {
        chosenDir ?? model.activeSession?.cwd ?? model.projects.compactMap(\.path).first
    }
}

/// Skills, agents and MCP servers: what the server has, and — for the file-backed
/// ones — a way into the same editor everything else uses.
struct ConfigListView: View {
    @EnvironmentObject var model: ConsoleModel
    let kind: String
    let title: String
    @State private var items: [[String: Any]] = []
    @State private var loading = true

    var body: some View {
        List {
            if items.isEmpty && !loading {
                Text("Nothing installed.").font(Typo.secondary).foregroundStyle(Palette.muted)
                    .listRowBackground(Palette.ground)
            }
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                let name = (item["name"] as? String) ?? (item["id"] as? String) ?? "—"
                let detail = (item["description"] as? String)
                    ?? (item["path"] as? String)
                    ?? (item["command"] as? String)
                    ?? (item["status"] as? String) ?? ""
                let path = item["path"] as? String

                Group {
                    if let path, path.hasSuffix(".md") || path.hasSuffix(".json") {
                        NavigationLink {
                            ScopedEditorView(scope: ConfigScope(id: path, title: name, path: path, detail: detail, dirty: false), filePath: path)
                        } label: { itemRow(name: name, detail: detail) }
                    } else {
                        itemRow(name: name, detail: detail)
                    }
                }
                .listRowBackground(Palette.card)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .overlay { if loading { ProgressView().tint(Palette.primary) } }
        // `config.changed` means the files behind this list were rewritten — by the
        // desktop console, by `claude mcp`, or by an agent. Re-running on the
        // version counter is what makes the event mean something.
        .task(id: model.configVersion) {
            items = (try? await model.api.configList(kind)) ?? []
            loading = false
        }
    }

    private func itemRow(name: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(name).font(Typo.body).lineLimit(1)
            if !detail.isEmpty {
                Text(detail).font(Typo.mono(11)).foregroundStyle(Palette.muted).lineLimit(2)
            }
        }
        .frame(minHeight: 48)
    }
}

/// A scoped editor. Same save beat as the file sheet, same dirty rules.
struct ScopedEditorView: View {
    @EnvironmentObject var model: ConsoleModel
    let scope: ConfigScope
    /// Set for project/local scopes — the server needs to know which project.
    var dir: String?
    /// When set, this is a plain file (CLAUDE.md and friends) rather than a
    /// settings scope, so it goes through the file routes.
    var filePath: String?
    @State private var text = ""
    @State private var original = ""
    @State private var loading = true
    @State private var saving = false
    @State private var error: String?

    private var dirty: Bool { text != original }

    var body: some View {
        VStack(spacing: 0) {
            if let error {
                Banner(kind: .error, text: error)
            }
            if loading {
                ProgressView().tint(Palette.primary).frame(maxHeight: .infinity)
            } else {
                TextEditor(text: $text)
                    .font(Typo.mono(13))
                    .scrollContentBackground(.hidden)
                    .background(Palette.terminalGround)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
            }
            HStack {
                Text(dirty ? "unsaved" : "saved").font(Typo.mono(11))
                    .foregroundStyle(dirty ? Palette.highlight : Palette.muted)
                Spacer()
                Text(validityNote).font(Typo.mono(11)).foregroundStyle(Palette.muted)
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
            .background(Palette.card)
        }
        .background(Palette.ground)
        .navigationTitle(scope.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await save() }
                } label: {
                    if saving { ProgressView().controlSize(.mini) } else { Text("Save").fontWeight(.semibold) }
                }
                .disabled(!dirty || saving)
            }
        }
        .task(id: model.configVersion) { await load() }
    }

    private var validityNote: String {
        guard filePath == nil || filePath?.hasSuffix(".json") == true else { return "" }
        return text.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) } != nil
            ? "valid JSON" : "not valid JSON yet"
    }

    private func load() async {
        do {
            if let filePath {
                text = (try await model.api.file(path: filePath)).content ?? ""
            } else {
                text = try await model.api.configSettings(scope: scope.id, dir: dir).content
            }
            original = text
        } catch {
            self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
        loading = false
    }

    private func save() async {
        saving = true
        do {
            if let filePath {
                _ = try await model.api.saveFile(path: filePath, content: text)
            } else {
                // The scoped route syntax-checks and schema-checks before writing.
                try await model.api.saveConfigSettings(scope: scope.id, dir: dir, content: text)
            }
            original = text
            error = nil
        } catch {
            self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
        saving = false
    }
}

/// A2#37 — CLAUDE.md is not one file. The server reports user, project, local and
/// rules; the app used to hardcode `~/.claude/CLAUDE.md` and hide the rest.
struct ClaudeMarkdownList: View {
    @EnvironmentObject var model: ConsoleModel
    let dir: String?
    @State private var entries: [[String: Any]] = []
    @State private var loading = true

    var body: some View {
        List {
            if entries.isEmpty && !loading {
                Text("No CLAUDE.md files for this scope yet.")
                    .font(Typo.secondary).foregroundStyle(Palette.muted)
                    .listRowBackground(Palette.ground)
            }
            ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                let path = (entry["path"] as? String) ?? ""
                let scope = (entry["scope"] as? String) ?? (entry["label"] as? String) ?? "file"
                let exists = (entry["exists"] as? Bool) ?? true
                NavigationLink {
                    ScopedEditorView(
                        scope: ConfigScope(id: path, title: scope, path: path, detail: path, dirty: false),
                        filePath: path
                    )
                } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(scope).font(Typo.body)
                        Text(ToolPresentation.shorten(path))
                            .font(Typo.mono(11))
                            .foregroundStyle(exists ? Palette.muted : Palette.muted.opacity(0.7))
                            .lineLimit(1)
                        if !exists {
                            Text("not created yet").font(Typo.meta).foregroundStyle(Palette.muted)
                        }
                    }
                    .frame(minHeight: 48)
                }
                .listRowBackground(Palette.card)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle("CLAUDE.md")
        .navigationBarTitleDisplayMode(.inline)
        .overlay { if loading { ProgressView().tint(Palette.primary) } }
        .task {
            entries = (try? await model.api.claudeMarkdown(dir: dir)) ?? []
            loading = false
        }
    }
}
