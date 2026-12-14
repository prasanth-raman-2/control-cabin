import SwiftUI

/// S3 · Chat list. Pinned first, then recency. A chat runs on the server, not in
/// this app — the empty state says so, because that is the product's whole premise.
struct ChatListView: View {
    @EnvironmentObject var model: ConsoleModel
    @State private var search = ""
    @State private var searchResults: ChatSearchResponse?
    @State private var searchError: String?
    @State private var searching = false
    @State private var renaming: StoredChat?
    @State private var renameText = ""
    @State private var deleting: StoredChat?
    @State private var deleteError: String?
    /// Archived rows, when this list is the Archived screen rather than Chats.
    var archivedOnly = false

    private var source: [StoredChat] { archivedOnly ? model.archivedChats : model.chats }

    private var filtered: [StoredChat] {
        guard !search.isEmpty else { return source }
        return source.filter {
            ChatLabel.title(for: $0).localizedCaseInsensitiveContains(search) ||
            $0.cwd.localizedCaseInsensitiveContains(search)
        }
    }

    private var connected: Bool {
        if case .open = model.connectionState { return true }
        return DemoData.isActive
    }

    private var pinned: [StoredChat] { filtered.filter(\.isPinned) }
    private var earlier: [StoredChat] { filtered.filter { !$0.isPinned } }

    var body: some View {
        Group {
            if archivedOnly {
                archivedList
            } else if !model.loadedChats {
                loadingState
            } else if model.chats.isEmpty && search.isEmpty {
                EmptyStateView(
                    title: "No chats yet",
                    message: "A chat runs on the server, not in this app. Start one and it keeps going when you put the phone away.",
                    actionTitle: "New chat",
                    action: { model.showNewSession = true }
                )
            } else {
                list
            }
        }
        .background(Palette.ground)
        .navigationTitle(archivedOnly ? "Archived" : "Chats")
        .navigationBarTitleDisplayMode(archivedOnly ? .inline : .automatic)
        .searchable(text: $search, prompt: archivedOnly ? "Filter archived chats" : "Search every chat")
        .task(id: search) { if !archivedOnly { await searchAllChats() } }
        .task { if archivedOnly { await model.loadArchived() } }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if !archivedOnly {
                // Reachable without scrolling past every chat first.
                NavigationLink { ProjectsView() } label: { Image(systemName: "folder") }
                    .accessibilityLabel("Projects and sessions")
                Button { model.showNewSession = true } label: {
                    Image(systemName: "plus").font(.system(size: 17, weight: .semibold))
                }
                .accessibilityLabel("New chat")
                .keyboardShortcut("n", modifiers: .command)
                }
            }
        }
        .alert("Rename chat", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("A name you will recognise later", text: $renameText)
            Button("Rename") {
                if let renaming { Task { await model.rename(renaming.chat_id, to: renameText) } }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        }
        .confirmationDialog(
            "Delete this chat?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete chat", role: .destructive) {
                if let deleting {
                    Task {
                        do { try await model.deleteChat(deleting.chat_id) }
                        catch { deleteError = "could not delete: \((error as? APIError)?.errorDescription ?? error.localizedDescription)" }
                    }
                }
                deleting = nil
            }
            Button("Keep it", role: .cancel) { deleting = nil }
        } message: {
            Text("The transcript and its persisted events are removed from the server. Any running turn is cancelled. This cannot be undone.")
        }
    }

    private var archivedList: some View {
        List {
            if let deleteError {
                Section {
                    Banner(kind: .error, text: deleteError, action: ("Dismiss", { self.deleteError = nil }))
                }
                .listRowBackground(Palette.ground)
            }
            if !model.loadedArchived {
                SkeletonRow().listRowBackground(Palette.ground)
            } else if filtered.isEmpty {
                Text(search.isEmpty
                     ? "Nothing archived. Archiving hides a chat from the list without deleting anything — search still finds it."
                     : "No archived chat matches.")
                    .font(Typo.secondary).foregroundStyle(Palette.muted)
                    .listRowBackground(Palette.ground)
            }
            ForEach(filtered) { row($0) }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await model.loadArchived() }
    }

    private var loadingState: some View {
        VStack(spacing: 10) {
            ForEach(0..<4, id: \.self) { _ in SkeletonRow() }
            Spacer()
        }
        .padding(Metrics.gutter)
    }

    private var list: some View {
        List {
            if search.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2 {
                Section {
                    if searching && searchResults == nil {
                        ProgressView("Searching conversations…")
                    }
                    if let searchResults, searchResults.indexing {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text(searchResults.progress.total > 0
                                 ? "Indexing \(searchResults.progress.done) of \(searchResults.progress.total) conversations"
                                 : "Finding conversations…")
                                .font(Typo.meta).foregroundStyle(Palette.muted)
                        }
                    }
                    if let searchError {
                        Text("Search failed: \(searchError)")
                            .font(Typo.secondary).foregroundStyle(Palette.destructive)
                    }
                    ForEach(searchResults?.hits ?? []) { hit in
                        Button { openSearchHit(hit) } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(ChatLabel.title(title: hit.title, prompt: hit.lastPrompt, whenISO: hit.mtime))
                                    .font(Typo.body).foregroundStyle(Palette.ink).lineLimit(1)
                                HStack(spacing: 6) {
                                    Text(ToolPresentation.shorten(hit.cwd ?? hit.projectId))
                                        .font(Typo.mono(11)).foregroundStyle(Palette.muted).lineLimit(1)
                                    if hit.chatId != nil {
                                        Text("· console chat").font(Typo.meta).foregroundStyle(Palette.muted)
                                    }
                                }
                                Text("\(hit.role == "title" ? "Title" : hit.role == "user" ? "You" : "Claude") · \(hit.snippet)")
                                    .font(Typo.secondary).foregroundStyle(Palette.muted).lineLimit(2)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 4)
                        }
                        .disabled(hit.cwd == nil)
                    }
                    if let searchResults, !searchResults.indexing && searchResults.hits.isEmpty {
                        Text("No conversations match this search.")
                            .font(Typo.secondary).foregroundStyle(Palette.muted)
                    }
                } header: { SectionLabel("Every conversation") }
            }
            if let deleteError {
                Section {
                    Banner(kind: .error, text: deleteError,
                           action: ("Dismiss", { self.deleteError = nil }))
                }
                .listRowBackground(Palette.ground)
            }
            if !pinned.isEmpty {
                Section {
                    ForEach(pinned) { row($0) }
                } header: { SectionLabel("Pinned") }
            }
            if !earlier.isEmpty {
                Section {
                    ForEach(earlier) { row($0) }
                } header: { SectionLabel(pinned.isEmpty ? "Chats" : "Earlier") }
            }
            if model.hasMoreChats && search.isEmpty {
                Section {
                    Button {
                        Task { await model.loadMoreChats() }
                    } label: {
                        HStack(spacing: 8) {
                            if model.loadingMoreChats { ProgressView() }
                            Text(model.loadingMoreChats ? "Loading…" : "Show older chats")
                                .font(Typo.body).foregroundStyle(Palette.highlight)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .disabled(model.loadingMoreChats)
                    .accessibilityIdentifier("load-more-chats")
                }
                .listRowBackground(Palette.ground)
            }
            Section {
                HStack(spacing: 6) {
                    StatusDot(state: connected ? .idle : .errored)
                    Text(URL(string: model.host)?.host ?? model.host)
                        .font(Typo.mono(11)).foregroundStyle(Palette.muted)
                    Text(connected ? "connected" : "reconnecting")
                        .font(Typo.mono(11)).foregroundStyle(Palette.muted)
                }
                .frame(minHeight: 32)
            }
            .listRowBackground(Palette.ground)

            Section {
                NavigationLink {
                    ProjectsView()
                } label: {
                    HStack {
                        Image(systemName: "folder").foregroundStyle(Palette.muted)
                        Text("Projects & sessions").font(Typo.body)
                        Spacer()
                        Text("\(model.projects.count)").font(Typo.mono(12)).foregroundStyle(Palette.muted)
                    }
                    .frame(minHeight: 44)
                }
                NavigationLink {
                    ChatListView(archivedOnly: true)
                } label: {
                    HStack {
                        Image(systemName: "archivebox").foregroundStyle(Palette.muted)
                        Text("Archived chats").font(Typo.body)
                    }
                    .frame(minHeight: 44)
                }
            }
            .listRowBackground(Palette.card)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await model.refreshAll() }
    }

    private func searchAllChats() async {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        searchResults = nil
        searchError = nil
        guard query.count >= 2 else { searching = false; return }
        searching = true
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        while !Task.isCancelled {
            do {
                let response = try await model.api.chatSearch(query)
                guard !Task.isCancelled else { return }
                searchResults = response
                searching = false
                if !response.indexing { return }
                try await Task.sleep(for: .seconds(1))
            } catch is CancellationError {
                return
            } catch {
                searchError = (error as? APIError)?.errorDescription ?? error.localizedDescription
                searching = false
                return
            }
        }
    }

    private func openSearchHit(_ hit: ChatSearchHit) {
        guard let cwd = hit.cwd else { return }
        if hit.chatId != nil {
            model.open(hit: hit)
        } else if let stored = model.chats.first(where: { $0.session_id == hit.sessionId }) {
            model.open(stored: stored)
        } else {
            let project = ProjectInfo(id: hit.projectId, path: cwd, sessionCount: 1, lastActivity: hit.mtime)
            let summary = SessionSummary(id: hit.sessionId, projectId: hit.projectId,
                                         title: hit.title, lastPrompt: hit.lastPrompt,
                                         mtime: hit.mtime, sizeBytes: 0)
            model.resume(project: project, session: summary)
        }
        model.activeSession?.searchTarget = hit.matchText
    }

    @ViewBuilder
    private func row(_ chat: StoredChat) -> some View {
        let live = model.openSessions[chat.chat_id]
        Button {
            model.open(stored: chat)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                StatusDot(state: live?.running == true ? .running : chat.runState)
                    .padding(.top, 4)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(ChatLabel.title(for: chat))
                            .font(Typo.body)
                            .foregroundStyle(Palette.ink)
                            .lineLimit(1)
                        if chat.isPinned {
                            Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(Palette.highlight)
                        }
                        if chat.historyOnly {
                            // the CLI transcript is gone; the next message starts a
                            // fresh session from the stored conversation
                            Image(systemName: "clock.arrow.circlepath")
                                .font(.system(size: 11)).foregroundStyle(Palette.muted)
                                .accessibilityLabel("History only")
                        }
                    }
                    HStack(spacing: 6) {
                        Text(ToolPresentation.shorten(chat.cwd))
                            .font(Typo.mono(12))
                            .foregroundStyle(Palette.muted)
                            .lineLimit(1)
                        Text("·").foregroundStyle(Palette.muted)
                        Text(statusLine(chat, live: live))
                            .font(Typo.meta)
                            .foregroundStyle(chat.status == "error" ? Palette.destructive : Palette.muted)
                            .lineLimit(1)
                        if chat.historyOnly {
                            Text("· history only").font(Typo.meta).foregroundStyle(Palette.muted)
                                .lineLimit(1).layoutPriority(1)
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(Palette.ground)
        .listRowSeparatorTint(Palette.border)
        .contextMenu {
            // Swipe actions are invisible until you try them; this is the same set
            // where a finger looks for it.
            Button {
                Task { await model.togglePin(chat) }
            } label: { Label(chat.isPinned ? "Unpin" : "Pin to top", systemImage: chat.isPinned ? "pin.slash" : "pin") }
            Button {
                renameText = chat.title ?? ""
                renaming = chat
            } label: { Label("Rename", systemImage: "pencil") }
            Button {
                UIPasteboard.general.string = chat.cwd
            } label: { Label("Copy directory", systemImage: "doc.on.doc") }
            Button { archive(chat) } label: {
                Label(chat.isArchived ? "Unarchive" : "Archive", systemImage: chat.isArchived ? "tray.and.arrow.up" : "archivebox")
            }
            Divider()
            Button(role: .destructive) { deleting = chat } label: { Label("Delete", systemImage: "trash") }
        }
        .swipeActions(edge: .leading) {
            Button {
                Task { await model.togglePin(chat) }
            } label: { Label(chat.isPinned ? "Unpin" : "Pin", systemImage: chat.isPinned ? "pin.slash" : "pin") }
                .tint(Palette.highlight)
            Button { archive(chat) } label: {
                Label(chat.isArchived ? "Unarchive" : "Archive", systemImage: chat.isArchived ? "tray.and.arrow.up" : "archivebox")
            }
            .tint(Palette.secondaryBorder)
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { deleting = chat } label: { Label("Delete", systemImage: "trash") }
            Button {
                renameText = chat.title ?? ""
                renaming = chat
            } label: { Label("Rename", systemImage: "pencil") }
                .tint(Palette.secondaryBorder)
        }
    }

    private func archive(_ chat: StoredChat) {
        Task {
            do { try await model.setArchived(chat, !chat.isArchived) }
            catch {
                // an older server accepts the PATCH and ignores the field; a refusal is worth saying
                deleteError = "could not \(chat.isArchived ? "unarchive" : "archive"): \((error as? APIError)?.errorDescription ?? error.localizedDescription)"
            }
        }
    }

    private func statusLine(_ chat: StoredChat, live: ChatSession?) -> String {
        if live?.running == true { return "running" }
        if chat.status == "error" { return "errored · \(ChatLabel.relative(from: chat.updated_at))" }
        return ChatLabel.relative(from: chat.updated_at)
    }
}

/// The CLI-session browser, on its own screen: it is filesystem history from
/// ~/.claude rather than console chats, and burying it under every chat meant
/// scrolling the whole list to reach it.
struct ProjectsView: View {
    @EnvironmentObject var model: ConsoleModel

    var body: some View {
        List {
            if model.projects.isEmpty {
                Text("No projects yet. These are the directories the CLI has run in.")
                    .font(Typo.secondary).foregroundStyle(Palette.muted)
                    .listRowBackground(Palette.ground)
            }
            ForEach(model.projects) { project in
                ProjectRow(project: project)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle("Projects & sessions")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refreshAll() }
    }
}

/// One project, expandable to the CLI sessions inside it.
struct ProjectRow: View {
    @EnvironmentObject var model: ConsoleModel
    let project: ProjectInfo
    @State private var expanded = false

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            if let sessions = model.sessions[project.id] {
                if sessions.isEmpty {
                    Text("no sessions").font(Typo.meta).foregroundStyle(Palette.muted)
                }
                ForEach(sessions) { session in
                    Button {
                        model.resume(project: project, session: session)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(ChatLabel.title(title: session.title,
                                                 prompt: session.lastPrompt,
                                                 whenISO: session.mtime))
                                .font(Typo.secondary).lineLimit(1)
                            Text(ChatLabel.relative(fromISO: session.mtime))
                                .font(Typo.meta).foregroundStyle(Palette.muted)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(project.path == nil)
                    // SwiftUI menus render buttons, not labels — the old version
                    // long-pressed to an empty menu. The absolute time is one tap
                    // away instead, on the row's own timestamp.
                    .contextMenu {
                        Button {
                            UIPasteboard.general.string = ChatLabel.absolute(fromISO: session.mtime)
                        } label: {
                            Label(ChatLabel.absolute(fromISO: session.mtime), systemImage: "clock")
                        }
                        if let prompt = session.lastPrompt, !prompt.isEmpty {
                            Button {
                                UIPasteboard.general.string = prompt
                            } label: {
                                Label(String(prompt.prefix(60)), systemImage: "text.quote")
                            }
                        }
                    }
                }
                if project.path == nil {
                    Text("the real directory of this project could not be resolved — these sessions can only be resumed from the Terminal tab")
                        .font(Typo.meta).foregroundStyle(Palette.muted)
                }
            } else {
                SkeletonBar(width: 180)
            }
        } label: {
            HStack {
                Text(ToolPresentation.shorten(project.path ?? project.id))
                    .font(Typo.mono(13)).lineLimit(1)
                Spacer()
                Text("\(project.sessionCount)").font(Typo.meta).foregroundStyle(Palette.muted)
            }
            .frame(minHeight: 44)
        }
        .listRowBackground(Palette.ground)
        .onChange(of: expanded) { _, isOpen in
            if isOpen, model.sessions[project.id] == nil {
                Task { await model.loadSessions(projectId: project.id) }
            }
        }
    }
}
