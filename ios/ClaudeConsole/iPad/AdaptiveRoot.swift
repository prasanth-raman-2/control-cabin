import SwiftUI

/// §6 breakpoints, decided by width rather than by device — Stage Manager gives
/// an arbitrary window, and Slide Over is narrower than a phone:
///
///   ≥1024pt  three columns: chats · transcript · inspector
///   700–1023 two columns: sidebar becomes a drawer, inspector becomes a sheet
///   <700     the iPhone layout verbatim, tab bar included — no third variant
struct AdaptiveRoot: View {
    @EnvironmentObject var model: ConsoleModel

    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            Group {
                if width >= 1024 {
                    SplitLayout(columns: .three)
                } else if width >= 700 {
                    SplitLayout(columns: .two)
                } else {
                    PhoneLayout()
                }
            }
            .animation(Motion.ease, value: width >= 1024)
        }
    }
}

/// The iPhone layout: three tabs, chats a navigation stack, files a sheet.
struct PhoneLayout: View {
    @EnvironmentObject var model: ConsoleModel

    var body: some View {
        TabView(selection: $model.tab) {
            NavigationStack {
                ChatListView()
                    .navigationDestination(item: $model.activeChatId) { chatId in
                        if let session = model.openSessions[chatId] {
                            ChatDetailView(session: session)
                        }
                    }
            }
            .tabItem { Label(Tab.chats.title, systemImage: Tab.chats.icon) }
            .badge(model.pendingPermissionCount)
            .tag(Tab.chats)

            NavigationStack { TodayView(today: model.today) }
                .tabItem { Label(Tab.today.title, systemImage: Tab.today.icon) }
                .tag(Tab.today)

            NavigationStack { TerminalTabView(terminal: model.terminal) }
                .tabItem { Label(Tab.terminal.title, systemImage: Tab.terminal.icon) }
                .tag(Tab.terminal)

            NavigationStack { BrowserView() }
                .tabItem { Label(Tab.browser.title, systemImage: Tab.browser.icon) }
                .tag(Tab.browser)

            NavigationStack { SettingsView() }
                .tabItem { Label(Tab.settings.title, systemImage: Tab.settings.icon) }
                .tag(Tab.settings)
        }
        .tint(Palette.primary)
        .sheet(isPresented: $model.showNewSession) { NewSessionSheet() }
        // The file sheet belongs to the whole layout, not to the transcript view:
        // attached inside a tab it stayed presented when you switched tabs, which
        // is how it ended up appearing over the terminal.
        .sheet(isPresented: Binding(
            get: { model.files.presented },
            set: { model.files.presented = $0 }
        )) { FileSheet(files: model.files) }
        .onChange(of: model.tab) { _, tab in
            if tab != .chats { model.files.presented = false }
        }
    }
}

/// The iPad layout. The inspector is one slot: the file sheet or session
/// settings, never both.
struct SplitLayout: View {
    enum Columns { case two, three }
    @EnvironmentObject var model: ConsoleModel
    let columns: Columns
    @State private var visibility: NavigationSplitViewVisibility = .all

    var body: some View {
        NavigationSplitView(columnVisibility: $visibility) {
            // The sidebar is the chat list plus the tab strip; the tabs choose what
            // the wide column shows. Terminal used to render here, inside 320pt —
            // about 35 columns, and because tmux sizes its shared window to the
            // most recent client, it reflowed the desktop console to match.
            VStack(spacing: 0) {
                ChatListView()
                Divider().overlay(Palette.border)
                HStack(spacing: 0) {
                    ForEach(Tab.allCases) { item in
                        Button {
                            model.tab = item
                        } label: {
                            VStack(spacing: 3) {
                                Image(systemName: item.icon).font(.system(size: 17))
                                Text(item.title).font(Typo.text(11))
                            }
                            .frame(maxWidth: .infinity, minHeight: 52)
                            .foregroundStyle(model.tab == item ? Palette.primary : Palette.muted)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(item.title)
                        .accessibilityAddTraits(model.tab == item ? [.isButton, .isSelected] : .isButton)
                    }
                }
                .background(Palette.card)
            }
            .navigationSplitViewColumnWidth(min: 280, ideal: 320, max: 380)
        } detail: {
            HStack(spacing: 0) {
                surface
                    .frame(maxWidth: .infinity)

                if columns == .three, model.inspector != .none {
                    Divider().overlay(Palette.border)
                    inspector
                        .frame(width: 320)
                        .transition(.move(edge: .trailing))
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .tint(Palette.primary)
        .sheet(isPresented: $model.showNewSession) { NewSessionSheet() }
        .sheet(isPresented: $model.showShortcuts) { ShortcutsSheet() }
        .sheet(isPresented: $model.showCommandPalette) { CommandPalette() }
        // Three columns show the file inline in the inspector; two columns have
        // nowhere to put it, so it becomes a sheet. Never both.
        .sheet(isPresented: Binding(
            get: { model.files.presented && !(columns == .three) },
            set: { model.files.presented = $0 }
        )) { FileSheet(files: model.files) }
        .onChange(of: model.files.presented) { _, presented in
            if presented, columns == .three { model.inspector = .file }
        }
        .background {
            // Keyboard shortcuts live on invisible buttons so they work wherever
            // focus is, exactly as the design's shortcuts sheet promises.
            VStack {
                Button("") { model.showNewSession = true }.keyboardShortcut("n", modifiers: .command)
                Button("") { visibility = visibility == .all ? .detailOnly : .all }.keyboardShortcut("1", modifiers: .command)
                Button("") { model.inspector = model.inspector == .file ? .none : .file }.keyboardShortcut("2", modifiers: .command)
                Button("") { model.inspector = model.inspector == .session ? .none : .session }.keyboardShortcut("3", modifiers: .command)
                Button("") { model.showShortcuts.toggle() }.keyboardShortcut("/", modifiers: .command)
                // ⌘K is in the shortcuts sheet, so it has to exist.
                Button("") { model.showCommandPalette = true }.keyboardShortcut("k", modifiers: .command)
            }
            .opacity(0)
            .accessibilityHidden(true)
        }
    }

    /// Whatever the tab strip currently points at, in the wide column — the
    /// terminal in particular needs every one of those points.
    @ViewBuilder
    private var surface: some View {
        switch model.tab {
        case .today: NavigationStack { TodayView(today: model.today) }
        case .terminal: NavigationStack { TerminalTabView(terminal: model.terminal) }
        case .browser: NavigationStack { BrowserView() }
        case .settings: NavigationStack { SettingsView() }
        case .chats:
            if let session = model.activeSession {
                NavigationStack { ChatDetailView(session: session) }
                    // without this SwiftUI reuses the view and the composer's
                    // half-typed draft and pending uploads follow you into
                    // whichever chat you switch to
                    .id(session.chatId)
            } else {
                EmptyStateView(
                    title: "Nothing running",
                    message: "Start a chat and it will show up here, even while the app is closed.",
                    actionTitle: "New chat",
                    action: { model.showNewSession = true }
                )
            }
        }
    }

    /// The inspector is one slot — and its close controls have to actually close
    /// it, which `dismiss()` cannot do outside a sheet.
    @ViewBuilder
    private var inspector: some View {
        switch model.inspector {
        case .file:
            FileSheet(files: model.files, onClose: { model.inspector = .none })
        case .session:
            if let session = model.activeSession {
                SessionSettingsSheet(session: session, onClose: { model.inspector = .none })
            }
        case .none:
            EmptyView()
        }
    }
}

struct ShortcutsSheet: View {
    @Environment(\.dismiss) private var dismiss

    private let shortcuts: [(String, String)] = [
        ("Command palette", "⌘K"),
        ("New chat", "⌘N"),
        ("Send / queue", "⌘⏎"),
        ("Sidebar · inspector · session", "⌘1 ⌘2 ⌘3"),
        ("Dismiss sheet / stop", "⎋"),
        ("Answer permission", "⌘⇧A / ⌘⇧D"),
    ]

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text("Keyboard").font(Typo.h2)
                ForEach(shortcuts, id: \.0) { row in
                    HStack {
                        Text(row.0).font(Typo.body)
                        Spacer()
                        Text(row.1).font(Typo.mono(13)).foregroundStyle(Palette.muted)
                    }
                }
                Divider().overlay(Palette.border)
                SectionLabel("With a hardware keyboard")
                Text("The terminal key bar is hidden — esc, tab and the control chords all exist on the keyboard. Its space goes back to the grid.")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
                Spacer()
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.ground)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

/// ⌘K — jump to any chat, or start one. Small on purpose: it exists because the
/// shortcuts sheet promises it, and because reaching a chat by name beats
/// scrolling a sidebar on a 13" screen.
struct CommandPalette: View {
    @EnvironmentObject var model: ConsoleModel
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var matches: [StoredChat] {
        guard !query.isEmpty else { return Array(model.chats.prefix(8)) }
        return model.chats.filter {
            ChatLabel.title(for: $0).localizedCaseInsensitiveContains(query) ||
            $0.cwd.localizedCaseInsensitiveContains(query)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Button {
                    dismiss()
                    model.showNewSession = true
                } label: {
                    Label("New chat", systemImage: "plus")
                }
                .listRowBackground(Palette.card)

                ForEach(matches) { chat in
                    Button {
                        model.open(stored: chat)
                        dismiss()
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(ChatLabel.title(for: chat)).font(Typo.body).lineLimit(1)
                            Text(ToolPresentation.shorten(chat.cwd))
                                .font(Typo.mono(11)).foregroundStyle(Palette.muted).lineLimit(1)
                        }
                        .frame(minHeight: 44)
                    }
                    .listRowBackground(Palette.card)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Palette.ground)
            .searchable(text: $query, prompt: "Go to chat")
            .navigationTitle("Go to")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
    }
}
