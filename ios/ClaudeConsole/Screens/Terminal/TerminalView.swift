import SwiftUI
import SwiftTerm

/// T1–T3 · Terminal, on a real emulator.
///
/// The previous version stripped ANSI and printed what was left, which is fine
/// for `ls` and useless for the two things this tab exists to run: tmux and the
/// claude TUI. Both position the cursor, repaint regions and expect the terminal
/// to be the size they were told. SwiftTerm does that properly, and — just as
/// important — reports the geometry that actually fits the phone, which is then
/// sent to the pty so the TUI lays itself out for this screen instead of 80x24.
struct TerminalTabView: View {
    @EnvironmentObject var model: ConsoleModel
    @ObservedObject private var terminalModel: TerminalModel
    @State private var detaching: TerminalSession?
    @State private var showKeys = true
    /// How far the soft keyboard reaches up the screen. Read directly rather than
    /// left to SwiftUI's automatic avoidance — see `body`.
    @State private var keyboardHeight: CGFloat = 0

    /// Height reserved for the key bar: one 44pt row plus its padding.
    private static let barHeight: CGFloat = 56

    init(terminal: TerminalModel) { _terminalModel = ObservedObject(wrappedValue: terminal) }

    private var terminal: TerminalModel { terminalModel }

    var body: some View {
        VStack(spacing: 0) {
            if !terminal.sessions.isEmpty { sessionTabs }

            if let session = terminal.active {
                ZStack {
                    // Identity matters here: UIViewRepresentable is structural, so
                    // without an .id every later session reused the FIRST session's
                    // emulator — output interleaved, and the scroll and keyboard
                    // buttons no-opped because the cache had no view under its id.
                    EmulatorView(session: session, model: terminal)
                        .id(session.id)
                        .opacity(session.alive ? 1 : 0.35)
                    if !session.alive { deadOverlay(session) }
                    if terminal.isHolding(session.id) { pausedBanner(session) }
                    if terminal.reattaching && session.receivedBytes == 0 {
                        VStack(spacing: 10) {
                            ProgressView().tint(Palette.primary)
                            Text("Reattaching to tmux…").font(Typo.secondary).foregroundStyle(Palette.muted)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Palette.terminalGround)
                    }
                }
                if showKeys { Color.clear.frame(height: Self.barHeight) }
            } else {
                EmptyStateView(
                    title: "No terminal attached",
                    message: "Attach the always-running claude session, or open a plain shell — identical to SSH.",
                    actionTitle: "Attach claude",
                    action: { model.openTerminal(.main) }
                )
            }
        }
        // The emulator's size IS the pty's size, and tmux resizes its shared window
        // to whichever client attached most recently — so letting the keyboard
        // shrink this view reflowed the TUI on the desktop console too, every time
        // someone typed on their phone. The geometry stays put; the key bar floats
        // above the keyboard instead, and the emulator keeps drawing behind it.
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .overlay(alignment: .bottom) {
            if showKeys, let session = terminal.active {
                keyBar(for: session)
                    .padding(.bottom, keyboardHeight)
                    .animation(Motion.ease, value: keyboardHeight)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
            guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
                  let window = UIApplication.shared.connectedScenes
                    .compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first
            else { return }
            // Distance from the bottom of the window, minus the inset the bar
            // already clears — zero for an undocked or floating keyboard.
            let overlap = window.bounds.maxY - frame.minY - window.safeAreaInsets.bottom
            keyboardHeight = max(0, overlap)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardHeight = 0
        }
        .background(Palette.terminalGround)
        .navigationTitle("Terminal")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Section("Attach") {
                        Button("claude (tmux · survives)", systemImage: "pin") { model.openTerminal(.main) }
                        if let chat = model.activeSession, let sessionId = chat.sessionId {
                            // The web console's handoff: a session is chat-driven or
                            // terminal-attached, never both, so the chat closes first.
                            Button("Attach current chat", systemImage: "arrow.left.arrow.right") {
                                let cwd = chat.cwd
                                model.closeChat(chat.chatId)
                                model.openTerminal(.claudeResume, cwd: cwd, resume: sessionId)
                            }
                        }
                        Button("New claude session", systemImage: "sparkles") { model.openTerminal(.claude, cwd: model.status?.home) }
                        Button("New shell", systemImage: "terminal") { model.openTerminal(.shell, cwd: model.status?.home) }
                    }
                    Section("This session") {
                        Button("Paste", systemImage: "doc.on.clipboard") {
                            if let text = UIPasteboard.general.string { terminal.input(text) }
                        }
                        Button(showKeys ? "Hide key bar" : "Show key bar", systemImage: "keyboard") { showKeys.toggle() }
                        Button("Smaller text", systemImage: "textformat.size.smaller") { terminal.setFontSize(terminal.fontSize - 1) }
                        Button("Larger text", systemImage: "textformat.size.larger") { terminal.setFontSize(terminal.fontSize + 1) }
                    }
                } label: { Image(systemName: "ellipsis.circle") }
                .accessibilityLabel("Terminal options")
            }
        }
        .confirmationDialog(
            "claude · tmux session",
            isPresented: Binding(get: { detaching != nil }, set: { if !$0 { detaching = nil } }),
            titleVisibility: .visible
        ) {
            Button("Detach") {
                if let detaching { terminal.detach(detaching.id) }
                detaching = nil
            }
            Button("Kill the session", role: .destructive) {
                if let detaching {
                    terminal.input("\u{02}", to: detaching.id)   // tmux prefix
                    terminal.input("&y", to: detaching.id)        // kill-session, confirmed
                    terminal.detach(detaching.id)
                }
                detaching = nil
            }
            Button("Cancel", role: .cancel) { detaching = nil }
        } message: {
            Text("Detach leaves it running on the server — everything on screen is still there when you come back. Killing it ends the session and whatever is running inside it; the scrollback is gone.")
        }
        .task {
            if terminal.sessions.isEmpty { model.openTerminal(.main) }
        }
    }

    private var sessionTabs: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(terminal.sessions) { session in
                    HStack(spacing: 6) {
                        if session.mode.survivesDisconnect {
                            Text("TMUX")
                                .font(Typo.text(8, weight: .bold))
                                .padding(.horizontal, 4).padding(.vertical, 2)
                                .background(Palette.primary.opacity(0.25))
                                .foregroundStyle(Palette.primary)
                                .clipShape(RoundedRectangle(cornerRadius: 3))
                        }
                        Text(session.title).font(Typo.mono(12))
                        if session.cols > 0 {
                            Text("\(session.cols)×\(session.rows)")
                                .font(Typo.mono(9)).foregroundStyle(Palette.muted)
                        }
                        Button {
                            if session.mode.survivesDisconnect { detaching = session }
                            else { terminal.detach(session.id) }
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 11, weight: .bold))
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(session.mode.survivesDisconnect
                                            ? "Detach \(session.title), keeps running"
                                            : "Close \(session.title)")
                    }
                    .padding(.horizontal, 10)
                    .background(session.id == terminal.activeId ? Palette.accent : Palette.card)
                    .foregroundStyle(session.id == terminal.activeId ? Palette.ink : Palette.muted)
                    .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                    .onTapGesture { terminal.activeId = session.id }
                    .accessibilityAddTraits(.isButton)
                    .accessibilityLabel("Switch to \(session.title)")
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
        }
        .background(Palette.card)
    }

    /// Held output is not lost output — say where it went, and get back in one tap.
    private func pausedBanner(_ session: TerminalSession) -> some View {
        VStack {
            Spacer()
            Button { scroll(session, .bottom) } label: {
                HStack(spacing: 6) {
                    Image(systemName: "pause.fill").font(.system(size: 10))
                    Text(terminal.heldBytes(session.id) > 0
                         ? "Paused · \(ToolPresentation.bytes(terminal.heldBytes(session.id))) waiting"
                         : "Paused — scrolled back")
                        .font(Typo.secondary)
                    Text("Jump to newest").font(Typo.secondary.weight(.semibold))
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Palette.accent)
                .foregroundStyle(Palette.ink)
                .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .padding(.bottom, 12)
        }
        .allowsHitTesting(true)
    }

    private func deadOverlay(_ session: TerminalSession) -> some View {
        VStack(spacing: 12) {
            Text("\(session.title) ended").font(Typo.h2)
            Text(session.mode.survivesDisconnect
                 ? "The connection dropped, so this viewer detached. The tmux session itself is still running on the server."
                 : "A plain shell dies with its socket. Scrollback is not kept.")
                .font(Typo.secondary).foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
            HStack(spacing: 10) {
                SecondaryButton(title: session.mode.survivesDisconnect ? "Re-attach" : "New shell", height: 44) {
                    if session.mode.survivesDisconnect { terminal.reattach(session.id) }
                    else { model.openTerminal(.shell, cwd: model.status?.home) }
                }
                SecondaryButton(title: "Close", height: 44) { terminal.detach(session.id) }
            }
            .frame(maxWidth: 320)
        }
        .padding(24)
        .background(Palette.ground.opacity(0.92))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .padding(24)
    }

    /// The live emulator for a session, when one exists.
    private func emulator(_ id: String) -> SwiftTerm.TerminalView? {
        TerminalViewCache.shared.existing(id) as? SwiftTerm.TerminalView
    }

    /// tmux and the claude TUI run on the alternate screen, which has no
    /// scrollback of its own — scrolling the emulator there does nothing, and the
    /// way back through history is tmux's copy mode.
    private func isAlternateScreen(_ id: String) -> Bool {
        emulator(id)?.getTerminal().isCurrentBufferAlternate ?? false
    }

    /// Move the viewport.
    ///
    /// SwiftTerm's `scrollUp`/`scroll(toPosition:)` are the wrong tools on iOS. The
    /// iOS `TerminalView` is a `UIScrollView` that draws the whole buffer and lets
    /// the scroll view clip it, so those calls move an internal cursor that changes
    /// `scrollPosition` — and then the very next feed calls `updateScroller()`,
    /// which assigns `contentOffset` straight back to the bottom. Measured: the
    /// position went 1.0 → 0.90 and not one pixel moved. The scroll view is the
    /// thing that actually scrolls, so move that.
    private func scroll(_ session: TerminalSession, _ amount: TerminalScroll) {
        // On the alternate screen there is no local scrollback at all — the buffer
        // is built without one — so scrolling the emulator would be a no-op for
        // every full-screen program, not just tmux.
        if isAlternateScreen(session.id) {
            if session.mode.survivesDisconnect {
                // tmux keeps the history: enter copy mode and move within it
                terminal.input("\u{02}[", to: session.id)
                switch amount {
                case .pageUp: terminal.input("\u{1B}[5~", to: session.id)
                case .pageDown: terminal.input("\u{1B}[6~", to: session.id)
                case .top: terminal.input("g", to: session.id)
                case .bottom: terminal.input("q", to: session.id)
                }
            } else {
                // anything else on the alternate screen (less, vim, the claude TUI)
                // handles page keys itself
                switch amount {
                case .pageUp: terminal.input("\u{1B}[5~", to: session.id)
                case .pageDown: terminal.input("\u{1B}[6~", to: session.id)
                case .top: terminal.input("\u{1B}[H", to: session.id)
                case .bottom: terminal.input("\u{1B}[F", to: session.id)
                }
            }
            return
        }
        guard let view = emulator(session.id) else { return }
        let maxOffset = max(0, view.contentSize.height - view.bounds.height)
        // A page, less a couple of lines of overlap so nothing is read twice or
        // skipped — the same courtesy `less` extends.
        let page = max(44, view.bounds.height - 40)
        let target: CGFloat
        switch amount {
        case .pageUp: target = view.contentOffset.y - page
        case .pageDown: target = view.contentOffset.y + page
        case .top: target = 0
        case .bottom: target = maxOffset
        }
        let clamped = min(maxOffset, max(0, target))
        view.setContentOffset(CGPoint(x: 0, y: clamped), animated: true)
        view.setNeedsDisplay()
        // Away from the bottom, the stream pauses: SwiftTerm snaps the offset back
        // down on every feed (`updateScroller`), which is exactly what made reading
        // back impossible while anything was printing.
        terminal.holdOutput(session.id, clamped < maxOffset - 1)
    }

    private func keyBar(for session: TerminalSession) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                // Put the keyboard away. SwiftTerm takes first responder on tap and
                // there was no way back out of it.
                barButton(icon: "keyboard.chevron.compact.down", label: "Hide the keyboard") {
                    _ = emulator(session.id)?.resignFirstResponder()
                }
                barButton(icon: "chevron.up.2", label: "Scroll up a page") { scroll(session, .pageUp) }
                barButton(icon: "chevron.down.2", label: "Scroll down a page") { scroll(session, .pageDown) }
                barButton(icon: "arrow.down.to.line", label: "Jump to the newest output") { scroll(session, .bottom) }
                Divider().frame(height: 28).overlay(Palette.border)
                ForEach(TerminalKey.allCases) { key in
                    Button { terminal.input(key.bytes, to: session.id) } label: {
                        Text(key.label)
                            .font(Typo.mono(13))
                            .frame(minWidth: 44, minHeight: 44)
                            .background(Palette.secondary)
                            .foregroundStyle(Palette.inkSecondary)
                            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(key.accessibilityName)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
        }
        .background(Palette.card)
    }

    private func barButton(icon: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 15))
                .frame(minWidth: 44, minHeight: 44)
                .background(Palette.secondary)
                .foregroundStyle(Palette.inkSecondary)
                .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// SwiftTerm's UIKit view, kept alive across tab switches so scrollback survives.
private struct EmulatorView: UIViewRepresentable {
    let session: TerminalSession
    let model: TerminalModel

    func makeCoordinator() -> Coordinator { Coordinator(ptyId: session.id, model: model) }

    /// Within this much of the end counts as "following the output".
    static let bottomSlack: CGFloat = 8

    func makeUIView(context: Context) -> SwiftTerm.TerminalView {
        let view = TerminalViewCache.shared.view(for: session.id) {
            SwiftTerm.TerminalView(frame: .zero)
        } as! SwiftTerm.TerminalView
        view.terminalDelegate = context.coordinator
        // SwiftTerm conforms to UIScrollViewDelegate but never assigns `delegate`,
        // so this takes nothing away from it — and it is how a finger drag gets to
        // pause the stream the same way the buttons do.
        view.delegate = context.coordinator
        applyTheme(to: view)
        view.font = UIFont.monospacedSystemFont(ofSize: model.fontSize, weight: .regular)
        view.isOpaque = true
        // SwiftTerm installs its own accessory row; with ours that is two rows of
        // esc/ctrl/arrows stealing height from an already-squeezed terminal.
        view.inputAccessoryView = nil
        // Without this the emulator never repaints when a scroll moves its bounds
        // origin: UIKit just re-positions the cached bitmap, so the same rows stayed
        // on screen and scrolling back looked broken however it was driven — the
        // buttons, and a finger drag too.
        view.contentMode = .redraw
        // 500 lines is SwiftTerm's default; the web console keeps 10,000.
        view.getTerminal().changeHistorySize(10_000)
        return view
    }

    func updateUIView(_ view: SwiftTerm.TerminalView, context: Context) {
        context.coordinator.ptyId = session.id
        let wanted = UIFont.monospacedSystemFont(ofSize: model.fontSize, weight: .regular)
        if view.font.pointSize != wanted.pointSize { view.font = wanted }
        // Reads AppearanceStore.shared inside a SwiftUI-tracked call, same as
        // every other Palette.xxx use — but SwiftTerm is UIKit underneath, so
        // unlike a native SwiftUI color the change needs an explicit re-apply.
        // The colour check is nearly free; the real cost (setNeedsDisplay) only
        // fires when something actually changed.
        applyTheme(to: view)
        // While the user has scrolled back, new bytes wait in `pending` rather than
        // yanking the viewport to the bottom.
        guard !model.isHolding(session.id) else { return }
        let bytes = model.drain(session.id)
        if !bytes.isEmpty { view.feed(byteArray: bytes[...]) }
    }

    /// Push the current theme's terminal colours into a live SwiftTerm instance.
    /// xterm on the web has the same problem (it cannot resolve a CSS custom
    /// property either) and solves it the same way: read the concrete colour,
    /// hand it to the emulator, `setNeedsDisplay`.
    private func applyTheme(to view: SwiftTerm.TerminalView) {
        let bg = UIColor(Palette.terminalGround)
        let fg = UIColor(Palette.terminalInk)
        let caret = UIColor(Palette.terminalCursor)
        // Every one of the 6 palette/mode combinations happens to change all
        // three colours together today, so gating on `bg` alone has never
        // missed an update — but that's a fact about the current colour table,
        // not a guarantee, so compare all three rather than leave a future
        // edit (one that changes ink or cursor without moving bg) a silent
        // landmine.
        guard view.nativeBackgroundColor != bg || view.nativeForegroundColor != fg || view.caretColor != caret else { return }
        view.backgroundColor = bg
        view.nativeBackgroundColor = bg
        view.nativeForegroundColor = fg
        view.caretColor = caret
        view.setNeedsDisplay()
    }

    final class Coordinator: NSObject, TerminalViewDelegate, UIScrollViewDelegate {
        var ptyId: String
        let model: TerminalModel

        init(ptyId: String, model: TerminalModel) {
            self.ptyId = ptyId
            self.model = model
        }

        /// Keystrokes — including everything the soft keyboard sends — go straight
        /// to the pty as bytes.
        func send(source: SwiftTerm.TerminalView, data: ArraySlice<UInt8>) {
            let id = ptyId
            Task { @MainActor in model.input(bytes: data, to: id) }
        }

        /// The fix that makes tmux usable: tell the pty how big this screen is.
        func sizeChanged(source: SwiftTerm.TerminalView, newCols: Int, newRows: Int) {
            let id = ptyId
            Task { @MainActor in model.resize(ptyId: id, cols: newCols, rows: newRows) }
        }

        /// A finger drag away from the end pauses the stream; back at the end
        /// resumes it. Only user-driven scrolling counts — SwiftTerm assigns
        /// `contentOffset` itself on every feed, and that must not toggle anything.
        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard scrollView.isDragging || scrollView.isDecelerating else { return }
            let maxOffset = max(0, scrollView.contentSize.height - scrollView.bounds.height)
            let following = scrollView.contentOffset.y >= maxOffset - EmulatorView.bottomSlack
            let id = ptyId
            Task { @MainActor in model.holdOutput(id, !following) }
        }

        func setTerminalTitle(source: SwiftTerm.TerminalView, title: String) {}
        func hostCurrentDirectoryUpdate(source: SwiftTerm.TerminalView, directory: String?) {}
        /// SwiftTerm reports every viewport move, including a finger drag. Anywhere
        /// but the bottom means the user is reading back, so the stream pauses —
        /// otherwise the next line of output snapped them to the end again.
        func scrolled(source: SwiftTerm.TerminalView, position: Double) {
            let id = ptyId
            let atBottom = position >= 0.999
            Task { @MainActor in model.holdOutput(id, !atBottom) }
        }
        func bell(source: SwiftTerm.TerminalView) {
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
        }
        func requestOpenLink(source: SwiftTerm.TerminalView, link: String, params: [String: String]) {
            guard let url = URL(string: link) else { return }
            Task { @MainActor in UIApplication.shared.open(url) }
        }
        func clipboardCopy(source: SwiftTerm.TerminalView, content: Data) {
            UIPasteboard.general.string = String(data: content, encoding: .utf8)
        }
        func clipboardRead(source: SwiftTerm.TerminalView) -> Data? {
            UIPasteboard.general.string.map { Data($0.utf8) }
        }
        func iTermContent(source: SwiftTerm.TerminalView, content: ArraySlice<UInt8>) {}
        func rangeChanged(source: SwiftTerm.TerminalView, startY: Int, endY: Int) {}
    }
}
