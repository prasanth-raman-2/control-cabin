import SwiftUI

/// C1–C5 · the chat itself. Stop lives in the nav bar so it survives any scroll
/// position, and the approvals bar appears when the blocking prompt is off-screen.
struct ChatDetailView: View {
    @EnvironmentObject var model: ConsoleModel
    @ObservedObject var session: ChatSession
    @State private var showSettings = false
    @State private var exported: URL?
    @State private var exporting = false
    @State private var promptVisible = true
    @State private var density: TranscriptDensity = .summary
    /// True while the reader is at the end. Scrolling up must not yank you back
    /// down on the next token, and the way back has to be one tap.
    @State private var stickBottom = true
    @State private var scrollTarget: String?
    /// Set once per chat, so opening one lands on the newest message.
    @State private var didLandAtBottom = false

    /// What "the bottom" actually is right now.
    ///
    /// Never the sentinel: it is a 1pt `Color.clear` at the end of a LazyVStack,
    /// so when you are far up the list it has not been realised and
    /// `scrollTo` has nothing to resolve — which is why "Jump to latest" did
    /// nothing from halfway up a long transcript, and why opening a chat left
    /// you on the oldest message. The last *real* row is always resolvable.
    private var bottomAnchor: String {
        if !session.perms.isEmpty { return "permission" }
        if !session.live.isEmpty || session.running { return "live" }
        return session.items.last?.id ?? "bottom-sentinel"
    }

    private var searchAnchor: String? {
        guard let needle = session.searchTarget, !needle.isEmpty else { return nil }
        for item in session.items {
            switch item {
            case .user(_, let text, _), .assistant(_, let text):
                if text.localizedCaseInsensitiveContains(needle) { return item.id }
            default: break
            }
        }
        return nil
    }

    private var reconnecting: Bool {
        if case .open = model.connectionState { return false }
        if case .idle = model.connectionState { return false }
        return true
    }

    var body: some View {
        VStack(spacing: 0) {
            if case .failed(let why) = model.connectionState {
                Banner(kind: .error,
                       text: why == "unauthorized"
                             ? "The server refused this connection — sign in again from Settings."
                             : "Live connection failed: \(why)",
                       action: ("Retry", { model.retryConnection() }))
            } else if reconnecting {
                Banner(kind: .warning, text: "Reconnecting — events will replay from where you left off.")
            }
            if !session.perms.isEmpty && !promptVisible {
                // The bar's whole job is to take you there.
                ApprovalsBar(count: session.perms.count) { scrollTarget = "permission" }
            }
            transcript
            ComposerView(session: session)
        }
        .background(Palette.ground)
        .navigationTitle(session.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(session.title).font(Typo.text(15, weight: .semibold)).lineLimit(1)
                    Text(subtitle).font(Typo.mono(10)).foregroundStyle(subtitleTint)
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                if session.running {
                    Button("Stop") { model.interrupt(session) }
                        .font(Typo.text(15, weight: .semibold))
                        .foregroundStyle(Palette.destructive)
                        .keyboardShortcut(.escape, modifiers: [])
                }
                // Kept while a turn runs: flipping to plan mode or bumping effort
                // mid-turn is exactly when you want them.
                Menu {
                    Button("Session settings") { showSettings = true }
                    Button(density == .summary ? "Show every tool call" : "Summarise tool calls") {
                        density = density == .summary ? .full : .summary
                    }
                    Button("Open a file…") { model.files.openFile(session.cwd) }
                    Button(exporting ? "Exporting…" : "Export Markdown") { exportMarkdown() }
                        .disabled(exporting || session.items.isEmpty)
                    Divider()
                    Button("Close chat") { model.closeChat(session.chatId) }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("Session details")
            }
        }
        .sheet(isPresented: $showSettings) {
            SessionSettingsSheet(session: session)
        }
        .sheet(item: $exported) { url in ShareSheet(url: url) }
    }

    private func exportMarkdown() {
        exporting = true
        Task {
            defer { exporting = false }
            do { exported = try await model.exportMarkdown(session) }
            catch {
                let why = (error as? APIError)?.errorDescription ?? error.localizedDescription
                session.notice = "Could not export this chat (\(why))."
            }
        }
    }

    private var subtitle: String {
        if session.running { return "working · \(session.perms.isEmpty ? "" : "paused")".trimmingCharacters(in: .whitespaces) }
        if !session.perms.isEmpty { return "paused — waiting on you" }
        return String(format: "%@ · $%.4f", ToolPresentation.shorten(session.cwd), session.costUSD)
    }

    private var subtitleTint: Color {
        session.perms.isEmpty ? Palette.muted : Palette.highlight
    }

    /// Land at the end, twice: the first pass realises the rows between here and
    /// there, the second corrects the offset once their real heights are known.
    /// One pass alone stops short on a long transcript.
    private func jumpToBottom(_ proxy: ScrollViewProxy, animated: Bool) {
        let anchor = bottomAnchor
        func go() { proxy.scrollTo(anchor, anchor: .bottom) }
        if animated { withAnimation(Motion.ease) { go() } } else { go() }
        DispatchQueue.main.async {
            proxy.scrollTo(anchor, anchor: .bottom)
            stickBottom = true
        }
    }

    private var transcript: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if session.replaying && session.items.isEmpty {
                        ForEach(0..<4, id: \.self) { _ in
                            VStack(alignment: .leading, spacing: 8) {
                                SkeletonBar(width: 240)
                                SkeletonBar(width: 180)
                            }
                        }
                    }

                    if !session.replaying && session.items.isEmpty && session.sessionId != nil
                        && session.live.isEmpty && !session.running {
                        Text("No messages are stored for this session — its history lives in ~/.claude and could not be loaded. The session itself still resumes: just send a message.")
                            .font(Typo.secondary).foregroundStyle(Palette.muted)
                            .padding(.vertical, 20)
                    }

                    ForEach(session.items) { item in
                        TranscriptItemView(item: item, density: density) { path in
                            model.files.openFile(path)
                        }
                        .id(item.id)
                        .background(item.id == searchAnchor ? Palette.highlight.opacity(0.12) : Color.clear)
                    }

                    if !session.live.isEmpty {
                        HStack(alignment: .bottom, spacing: 2) {
                            MarkdownText(text: session.live) { model.files.openFile($0) }
                            Rectangle().fill(Palette.primary).frame(width: 8, height: 17)
                                .opacity(0.9)
                        }
                        .id("live")
                    } else if session.running {
                        Text(session.thinkingLive ? "thinking…" : "working…")
                            .font(Typo.display(14, weight: .regular)).italic()
                            .foregroundStyle(Palette.muted)
                            .accessibilityAddTraits(.updatesFrequently)
                            .id("live")
                    }

                    if let notice = session.notice {
                        Banner(kind: .info, text: notice)
                    }
                    if let error = session.error {
                        Banner(kind: .error, text: error)
                    }

                    ForEach(Array(session.perms.enumerated()), id: \.element.requestId) { index, request in
                        if !request.questions.isEmpty {
                            // Not a permission to grant — a form to fill in.
                            QuestionCardView(
                                request: request,
                                onSubmit: { answers in
                                    model.answer(questions: request, in: session, answers: answers)
                                },
                                onSkip: { model.answer(permission: request, in: session, allow: true) }
                            )
                            .id("permission")
                            .onAppear { promptVisible = true }
                            .onDisappear { promptVisible = false }
                        } else if index == 0 {
                            PermissionCardView(
                                request: request,
                                queuePosition: session.perms.count > 1 ? (index + 1, session.perms.count) : nil,
                                onAllowOnce: { model.answer(permission: request, in: session, allow: true) },
                                onAllowAlways: { model.answer(permission: request, in: session, allow: true, always: true) },
                                onDeny: { model.answer(permission: request, in: session, allow: false) },
                                onAllowAll: session.perms.count > 1 ? {
                                    for pending in session.perms {
                                        model.answer(permission: pending, in: session, allow: true, always: true)
                                    }
                                } : nil
                            )
                            .id("permission")
                            .onAppear { promptVisible = true }
                            .onDisappear { promptVisible = false }
                        } else {
                            PermissionQueueRow(request: request, position: index + 1, total: session.perms.count)
                        }
                    }
                    // Whether this is on screen is what "at the bottom" means; it
                    // is cheaper and more reliable than watching scroll offsets,
                    // and it works on iOS 17.
                    // 1pt was too small for a LazyVStack to report reliably, so
                    // the button sometimes failed to appear when you scrolled up.
                    Color.clear
                        .frame(height: 12)
                        .id("bottom-sentinel")
                        .onAppear { stickBottom = true }
                        .onDisappear { stickBottom = false }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: session.items.count) { _, count in
                // Opening a stored chat replays its whole history in one commit.
                // Until this, the view simply stayed where the replay put it —
                // the top — so every past chat opened on its oldest message.
                if !didLandAtBottom && count > 0 {
                    didLandAtBottom = true
                    if let anchor = searchAnchor {
                        stickBottom = false
                        DispatchQueue.main.async { proxy.scrollTo(anchor, anchor: .center) }
                    } else {
                        jumpToBottom(proxy, animated: false)
                    }
                    return
                }
                guard stickBottom else { return }
                jumpToBottom(proxy, animated: true)
            }
            // A replay that finishes with the history already in place (a chat
            // reopened from memory) never changes the count.
            .onChange(of: session.replaying) { _, replaying in
                guard !replaying, !didLandAtBottom, !session.items.isEmpty else { return }
                didLandAtBottom = true
                if let anchor = searchAnchor {
                    stickBottom = false
                    DispatchQueue.main.async { proxy.scrollTo(anchor, anchor: .center) }
                } else {
                    jumpToBottom(proxy, animated: false)
                }
            }
            .task {
                guard !didLandAtBottom, !session.items.isEmpty else { return }
                didLandAtBottom = true
                if let anchor = searchAnchor {
                    stickBottom = false
                    DispatchQueue.main.async { proxy.scrollTo(anchor, anchor: .center) }
                } else {
                    jumpToBottom(proxy, animated: false)
                }
            }
            .onChange(of: session.searchTarget) { _, _ in
                if let anchor = searchAnchor {
                    stickBottom = false
                    withAnimation(Motion.ease) { proxy.scrollTo(anchor, anchor: .center) }
                }
            }
            // The live buffer is what actually moves during a turn; without this the
            // reply ran off the bottom of the screen while you watched.
            .onChange(of: session.live) { _, _ in
                guard stickBottom else { return }
                proxy.scrollTo(bottomAnchor, anchor: .bottom)
            }
            .onChange(of: session.perms.count) { _, count in
                if count > 0 { withAnimation(Motion.ease) { proxy.scrollTo("permission", anchor: .bottom) } }
            }
            .onChange(of: scrollTarget) { _, target in
                guard let target else { return }
                scrollTarget = nil
                if target == "permission" {
                    withAnimation(Motion.ease) { proxy.scrollTo(target, anchor: .bottom) }
                    stickBottom = false
                } else {
                    jumpToBottom(proxy, animated: true)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if !stickBottom {
                    Button {
                        scrollTarget = "bottom"
                    } label: {
                        Label("Jump to latest", systemImage: "arrow.down")
                            .font(Typo.text(13, weight: .semibold))
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(Palette.card)
                            .foregroundStyle(Palette.ink)
                            .clipShape(Capsule())
                            .overlay(Capsule().stroke(Palette.border, lineWidth: 1))
                            .shadow(radius: 6, y: 2)
                    }
                    .buttonStyle(.plain)
                    .padding(16)
                }
            }
        }
    }
}

/// C6 · session settings. Each control states its effect on the running session:
/// effort restarts it, permission mode does not.
struct SessionSettingsSheet: View {
    @EnvironmentObject var model: ConsoleModel
    @ObservedObject var session: ChatSession
    /// As with FileSheet: inline in the iPad inspector, `dismiss()` does nothing.
    var onClose: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var renaming = false
    @State private var newTitle = ""
    @State private var confirmDelete = false

    private var modelChoices: [String] {
        let offered = session.models.isEmpty ? ModelLabel.choices : session.models.map(\.value)
        var seen = Set<String>()
        return (["claude-opus-5-5", "claude-fable-5-2"] + offered + [session.model ?? ""])
            .filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    private let modes = PermissionModeLabel.all
    private let efforts = ["", "low", "medium", "high", "xhigh", "max"]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker("Model", selection: Binding(
                        get: { session.model ?? "" },
                        set: { model.setModel($0, in: session) }
                    )) {
                        Text("from settings.json").tag("")
                        ForEach(modelChoices, id: \.self) { value in
                            // the picker showed wire ids like claude-opus-5-20260101
                            Text(displayName(for: value)).tag(value)
                        }
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Picker("Permission mode", selection: Binding(
                            get: { session.permMode },
                            set: { model.setPermissionMode($0, in: session) }
                        )) {
                            ForEach(modes, id: \.self) { Text(PermissionModeLabel.pretty($0)).tag($0) }
                        }
                        Text("Takes effect on the next tool call. The running turn is not interrupted.")
                            .font(Typo.meta).foregroundStyle(Palette.muted)
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Picker("Reasoning effort", selection: Binding(
                            get: { session.effort },
                            set: { model.setEffort($0, in: session) }
                        )) {
                            ForEach(efforts, id: \.self) { Text($0.isEmpty ? "from settings.json" : $0).tag($0) }
                        }
                        Text("Changing effort **restarts this session.** History is resumed, so the transcript stays — but anything mid-flight stops. It takes a few seconds.")
                            .font(Typo.meta).foregroundStyle(Palette.highlight)
                    }
                }
                .listRowBackground(Palette.card)

                Section {
                    row("Working directory", ToolPresentation.shorten(session.cwd))
                    if let id = session.sessionId {
                        HStack {
                            Text("Session id").font(Typo.body)
                            Spacer()
                            Text(id.prefix(4) + "…" + id.suffix(4)).font(Typo.mono(12)).foregroundStyle(Palette.muted)
                            Button("Copy") { UIPasteboard.general.string = id }
                                .font(Typo.meta).foregroundStyle(Palette.accentInk)
                        }
                    }
                    row("Cost this session", String(format: "$%.4f", session.costUSD))
                    row("Started", ChatLabel.relative(from: session.startedAt))
                }
                .listRowBackground(Palette.card)

                Section {
                    Button("Rename chat") { newTitle = session.title; renaming = true }
                    Button("Close chat") { model.closeChat(session.chatId); dismiss() }
                    Button("Delete chat", role: .destructive) { confirmDelete = true }
                }
                .listRowBackground(Palette.card)
            }
            .scrollContentBackground(.hidden)
            .background(Palette.ground)
            .navigationTitle("Session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { onClose?() ?? dismiss() } } }
            .alert("Rename chat", isPresented: $renaming) {
                TextField("Title", text: $newTitle)
                Button("Rename") { Task { await model.rename(session.chatId, to: newTitle) } }
                Button("Cancel", role: .cancel) {}
            }
            .confirmationDialog("Delete this chat?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete chat", role: .destructive) {
                    Task { try? await model.deleteChat(session.chatId) }
                    dismiss()
                }
                Button("Keep it", role: .cancel) {}
            } message: {
                Text("The transcript and its persisted events are removed from the server. Any running turn is cancelled. This cannot be undone.")
            }
        }
    }

    /// Prefer the CLI's own display name when it sent one.
    private func displayName(for value: String) -> String {
        session.models.first { $0.value == value }?.displayName ?? ModelLabel.pretty(value)
    }

    private func row(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).font(Typo.body)
            Spacer()
            Text(value).font(Typo.mono(12)).foregroundStyle(Palette.muted).lineLimit(1)
        }
    }
}
