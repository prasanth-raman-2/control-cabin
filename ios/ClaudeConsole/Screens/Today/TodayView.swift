import SwiftUI

/// Today: the morning briefing, todos, and the calendar — the same page the
/// web console makes its home screen, read from the same `/api/todos`,
/// `/api/events` and `/api/briefing/*` routes (`server/src/planner.ts`,
/// `briefing.ts`). See `TodayModel` for what did NOT come along in this first
/// iOS pass (live WS updates, the model-made colour/art palette, calendar feed
/// subscriptions) and why each cut is a reasonable one, not an oversight.
/// Two sections, not one long scroll — mirrors the web console's split:
/// "Briefing" is a read (quest, news, learn, reflect, the chat starter),
/// "Focus & Plan" is a worklist (focus picks, the full todo list, calendar).
/// They used to be crammed onto one page; a switch replaces the scroll.
enum TodayTab: String {
    case briefing, plan
}

struct TodayView: View {
    @EnvironmentObject var model: ConsoleModel
    @ObservedObject private var today: TodayModel
    @State private var newTodoText = ""
    @State private var newEventTitle = ""
    @State private var newEventDate = Date()
    @State private var addingEvent = false
    @State private var reflectDraft = ""
    @State private var chatDraft = ""
    @State private var noteDraft = ""
    // Manual UserDefaults read/write, not @AppStorage — matches how every
    // other persisted preference in this app is done (TerminalModel.fontSize,
    // AppearanceStore), rather than mixing two patterns for the same thing.
    @State private var todayTab: TodayTab = TodayTab(rawValue: UserDefaults.standard.string(forKey: "cc.todayTab") ?? "") ?? .briefing

    init(today: TodayModel) { _today = ObservedObject(wrappedValue: today) }

    var body: some View {
        List {
            hero
            tabSwitcher
            if let error = today.error {
                Section {
                    Banner(kind: .error, text: error, action: ("Dismiss", { today.error = nil }))
                }
                .listRowBackground(Palette.ground)
            }
            switch todayTab {
            case .briefing:
                chatStarterSection
                questSection
                yesterdaySection
                learnSection
                newsSection(kind: "tech", title: "In tech", items: today.briefing?.briefing?.tech ?? [], half: .tech)
                newsSection(kind: "world", title: "In the world", items: today.briefing?.briefing?.world ?? [], half: .world)
                reflectSection
                steerSection
                progressSection
            case .plan:
                focusSection
                todosSection
                calendarSection
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle("Today")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink { NewsArchiveView(news: model.news) } label: {
                    Image(systemName: "newspaper")
                }
                .accessibilityLabel("News archive")
            }
        }
        .refreshable { await today.refresh() }
        .task {
            if !today.loaded { await today.refresh() }
        }
        .onChange(of: today.briefing?.reflection?.answer) { _, answer in reflectDraft = answer ?? "" }
        .onChange(of: todayTab) { _, tab in UserDefaults.standard.set(tab.rawValue, forKey: "cc.todayTab") }
        // One reset for every way the sheet can close (Cancel, Add, swipe-down) —
        // duplicating it in each button action left a cancel-with-typed-title, or
        // any successful add, showing leftover text/date on the next open.
        .sheet(isPresented: $addingEvent, onDismiss: { newEventTitle = ""; newEventDate = Date() }) { addEventSheet }
    }

    private var tabSwitcher: some View {
        Picker("Today section", selection: $todayTab) {
            Text("Briefing").tag(TodayTab.briefing)
            Text("Focus & Plan").tag(TodayTab.plan)
        }
        .pickerStyle(.segmented)
        .listRowInsets(EdgeInsets())
        .padding(.vertical, 4)
        .listRowBackground(Palette.ground)
    }

    // MARK: - Chat starter
    //
    // The claude.ai-homepage move, personalized: a greeting, a few starter
    // prompts grounded in the actual day (server-generated — see
    // `BriefingSuggestion`, never generic), and a box to type your own.
    // Submitting either opens a brand-new chat with that as the first message.

    private var chatStarterSection: some View {
        Section {
            Text("What are we building today?")
                .font(Typo.text(19, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
            let suggestions = today.briefing?.briefing?.suggestions ?? []
            if !suggestions.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(suggestions.indices, id: \.self) { i in
                            let sg = suggestions[i]
                            Button {
                                startChat(sg.prompt)
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: briefSymbol(sg.icon, fallback: "sparkle")).font(.system(size: 12))
                                    Text(sg.title).font(Typo.text(13, weight: .medium))
                                }
                                .padding(.horizontal, 12)
                                .frame(minHeight: 40)
                                .background(Palette.secondary)
                                .foregroundStyle(Palette.inkSecondary)
                                .clipShape(Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.vertical, 2)
                }
                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 4, trailing: 0))
            }
            HStack(spacing: 8) {
                TextField("Or ask about anything else", text: $chatDraft, axis: .vertical)
                    .font(Typo.body)
                    .onSubmit { submitChatDraft() }
                Button {
                    submitChatDraft()
                } label: {
                    Image(systemName: "paperplane.fill")
                }
                .buttonStyle(.borderedProminent)
                .disabled(chatDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        } header: { SectionLabel("Start a chat") }
        .listRowBackground(Palette.card)
    }

    private func submitChatDraft() {
        let text = chatDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        chatDraft = ""
        startChat(text)
    }

    private func startChat(_ prompt: String) {
        let session = model.newChat(cwd: model.status?.home ?? "~")
        model.send(prompt, in: session)
        model.tab = .chats
    }

    // MARK: - Hero

    private var b: Briefing? { today.briefing?.briefing }
    private var theme: BriefTheme { BriefTheme.named(b?.theme, dark: AppearanceStore.shared.resolvedIsDark) }

    private var hero: some View {
        Section {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(heroDateLabel).font(Typo.chip).tracking(1).foregroundStyle(theme.ink.opacity(0.8))
                        Text(b?.title ?? "Today").font(Typo.h1).foregroundStyle(Palette.ink)
                        if let headline = b?.headline {
                            Text(headline).font(Typo.text(16, weight: .medium)).italic().foregroundStyle(theme.ink)
                        }
                    }
                    Spacer()
                    ProgressRing(pct: statsPct, tint: theme.mark)
                }
                if let greeting = b?.greeting {
                    Text(greeting).font(Typo.secondary).foregroundStyle(Palette.ink.opacity(0.9))
                }
                statsRow
                if today.regenerating || today.briefing?.status == .generating {
                    HStack(spacing: 6) {
                        ProgressView().tint(theme.brief)
                        Text(today.briefing?.status == .regenerating ? "Rewriting…" : "Writing this morning's briefing…")
                            .font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                } else if today.briefing?.status == .scheduled {
                    Text("Today's is written at \(String(format: "%02d", today.briefing?.scheduledHour ?? 6)):00.")
                        .font(Typo.meta).foregroundStyle(Palette.muted)
                } else {
                    Button {
                        Task { await today.regenerate() }
                    } label: {
                        Label("Regenerate", systemImage: "arrow.clockwise")
                    }
                    .font(Typo.meta).foregroundStyle(theme.ink)
                }
            }
            .padding(.vertical, 8)
            .listRowInsets(EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16))
        }
        .listRowBackground(theme.wash)
    }

    private var heroDateLabel: String {
        let f = DateFormatter()
        f.dateFormat = "EEEE, d MMMM"
        return f.string(from: Date()).uppercased()
    }

    private var statsPct: Double {
        let today0 = TodayModel.isoDate(offsetDays: 0)
        let due = today.todos.filter { $0.step_of == nil && ($0.due.map { $0 <= today0 } ?? false) }
        if due.isEmpty { return today.doneTodos.isEmpty ? 0 : 1 }
        return Double(due.filter(\.isDone).count) / Double(due.count)
    }

    private var statsRow: some View {
        let todayISO = TodayModel.isoDate(offsetDays: 0)
        let doneToday = today.todos.filter { $0.done_at.map { Self.isoDate(fromMillis: $0) == todayISO } ?? false }.count
        let habits = today.todos.filter { $0.isRepeating && !$0.isDone }.count
        let open = today.openTodos.count
        return HStack(spacing: 14) {
            statChip(icon: "checkmark.circle.fill", value: doneToday, label: "done today")
            statChip(icon: "flame.fill", value: habits, label: "habits live")
            statChip(icon: "trophy.fill", value: open, label: "open")
            if let streak = today.briefing?.streak, streak > 0 {
                Text("\(streak)-day streak").font(Typo.meta.weight(.semibold)).foregroundStyle(theme.ink)
            }
        }
    }

    private func statChip(icon: String, value: Int, label: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: icon).font(.system(size: 10)).foregroundStyle(theme.mark)
            Text("\(value)").font(Typo.meta.weight(.semibold)).foregroundStyle(Palette.ink)
            Text(label).font(Typo.meta).foregroundStyle(Palette.muted)
        }
    }

    // MARK: - Quest

    @ViewBuilder
    private var questSection: some View {
        // Bind once rather than force-unwrapping the computed `b` at each use
        // below (`b` re-reads `today.briefing?.briefing` on every access — safe
        // today only because a SwiftUI body evaluates synchronously with
        // nothing that could change it mid-expression; a local `let` doesn't
        // depend on that staying true).
        if let b, let quest = b.quest {
            let parent = today.questParent
            let steps = parent.map { today.steps(of: $0.id) } ?? []
            let done = steps.filter(\.isDone).count
            let questDone = today.briefing?.quest?.done_at != nil
            let accepted = today.briefing?.quest?.accepted_at != nil

            Section {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: briefSymbol(quest.icon, fallback: "target"))
                        .font(.system(size: 20)).foregroundStyle(theme.mark)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("TODAY'S QUEST" + (quest.minutes.map { " · about \(Int($0)) min" } ?? ""))
                            .font(Typo.chip).tracking(1).foregroundStyle(Palette.muted)
                        Text(quest.title)
                            .font(Typo.text(18, weight: .semibold))
                            .strikethrough(questDone)
                            .foregroundStyle(questDone ? Palette.muted : Palette.ink)
                        // The model's argument for today. `why` belongs to the
                        // quest and survives a swap; `nudge` was written for
                        // whichever quest was showing when the briefing was
                        // generated, and the server blanks it on a swap.
                        if let why = quest.why, !why.isEmpty {
                            Text(why).font(Typo.secondary).foregroundStyle(Palette.ink.opacity(0.9))
                        } else if !b.nudge.isEmpty, b.nudge != quest.title {
                            Text(b.nudge).font(Typo.secondary).foregroundStyle(Palette.muted)
                        }
                    }
                    Spacer()
                    Button {
                        Task {
                            if questDone { await today.setQuest(done: false) }
                            else if accepted { await today.setQuest(done: true) }
                            else { await today.setQuest(accepted: true) }
                        }
                    } label: {
                        Text(questDone ? "Done" : accepted ? "Mark done" : "Accept")
                    }
                    .buttonStyle(BriefFillStyle(quiet: questDone, theme: theme))
                }
                .padding(.vertical, 4)

                // Swapping is the server's move: it records the rejected title
                // so tomorrow does not offer it again, and refuses once the
                // quest is started (its steps are already todos by then).
                if let alternatives = quest.alternatives, !alternatives.isEmpty, !accepted, !questDone {
                    Menu {
                        ForEach(alternatives.indices, id: \.self) { i in
                            Button {
                                Task { await today.swapQuest(to: alternatives[i].title) }
                            } label: {
                                Label(alternatives[i].title, systemImage: briefSymbol(alternatives[i].icon, fallback: "target"))
                            }
                        }
                    } label: {
                        Label("Not today — offer another", systemImage: "arrow.2.squarepath")
                            .font(Typo.meta).foregroundStyle(theme.ink)
                    }
                }

                if !steps.isEmpty {
                    ProgressView(value: Double(done), total: Double(steps.count))
                        .tint(theme.mark)
                    ForEach(steps) { step in todoRow(step, compact: true) }
                } else if let planned = quest.steps, !planned.isEmpty {
                    ForEach(planned.indices, id: \.self) { i in
                        HStack {
                            Text("\(i + 1).").font(Typo.mono(11)).foregroundStyle(Palette.muted)
                            Text(planned[i].text).font(Typo.secondary).foregroundStyle(Palette.muted)
                            Spacer()
                            if let m = planned[i].minutes { Text("\(Int(m))m").font(Typo.mono(11)).foregroundStyle(Palette.muted) }
                        }
                    }
                    Text("Accept to put these in your todo list.").font(Typo.meta).foregroundStyle(Palette.muted)
                }
            }
            .listRowBackground(Palette.card)
        }
    }

    // MARK: - Yesterday

    @ViewBuilder
    private var yesterdaySection: some View {
        if let note = b?.yesterday?.note {
            Section {
                Text(note).font(Typo.secondary).foregroundStyle(Palette.ink)
                if let y = today.briefing?.yesterday {
                    Text("\(y.done.count) done · \(y.reads) read" + (y.learned ? " · lesson taken in" : ""))
                        .font(Typo.meta).foregroundStyle(Palette.muted)
                }
            } header: { SectionLabel("Yesterday") }
            .listRowBackground(Palette.card)
        }
    }

    // MARK: - Learn

    @ViewBuilder
    private var learnSection: some View {
        if let learn = b?.learn {
            let key = itemKey("learn", learn.title)
            let got = today.briefing?.read.contains(key) ?? false
            Section {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: briefSymbol(learn.icon, fallback: "brain")).font(.system(size: 18)).foregroundStyle(theme.mark)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(learn.title).font(Typo.text(16, weight: .semibold))
                        Text(learn.body).font(Typo.secondary).foregroundStyle(Palette.ink.opacity(0.9))
                    }
                }
                HStack {
                    Button(got ? "Got it ✓" : "Got it") { Task { await today.markRead(key, read: !got) } }
                        .buttonStyle(BriefFillStyle(quiet: got, theme: theme))
                    if let urlStr = learn.url, let url = URL(string: urlStr) {
                        Link("Go deeper", destination: url).font(Typo.meta)
                    }
                }
            } header: { SectionLabel("Learn") }
            .listRowBackground(Palette.card)
        }
    }

    // MARK: - Focus

    @ViewBuilder
    private var focusSection: some View {
        let focus = b?.focus
        let events = focus?.events ?? []
        if !today.focusTodos.isEmpty || !events.isEmpty || !(focus?.note ?? "").isEmpty {
            Section {
                // Indexed, not `id: \.self` — these are free-text lines the model
                // wrote, and two events with identical text (or an empty one) would
                // otherwise collide on identity.
                ForEach(Array(events.enumerated()), id: \.offset) { _, e in
                    Text(e).font(Typo.mono(13)).foregroundStyle(Palette.ink)
                }
                ForEach(today.focusTodos) { todoRow($0, compact: true) }
                if let note = focus?.note, !note.isEmpty {
                    Text(note).font(Typo.meta).foregroundStyle(Palette.muted)
                }
            } header: { SectionLabel("Focus") }
            .listRowBackground(Palette.card)
        }
    }

    // MARK: - Todos

    private var todosSection: some View {
        Section {
            HStack {
                TextField("Add a todo", text: $newTodoText)
                    .font(Typo.body)
                    .onSubmit { Task { await submitTodo() } }
                Button("Add") { Task { await submitTodo() } }
                    .disabled(newTodoText.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            ForEach(today.openTodos) { todo in
                VStack(alignment: .leading, spacing: 2) {
                    todoRow(todo)
                    ForEach(today.steps(of: todo.id)) { step in todoRow(step, compact: true) }
                }
            }
            if !today.doneTodos.isEmpty {
                DisclosureGroup("\(today.doneTodos.count) done") {
                    ForEach(today.doneTodos) { todoRow($0) }
                }
                .font(Typo.meta).foregroundStyle(Palette.muted)
            }
            if today.openTodos.isEmpty && today.doneTodos.isEmpty {
                Text("No todos yet").font(Typo.meta).foregroundStyle(Palette.muted)
            }
        } header: { SectionLabel("Todos") }
        .listRowBackground(Palette.card)
    }

    private func submitTodo() async {
        let text = newTodoText.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return }
        newTodoText = ""
        await today.addTodo(text)
    }

    private func todoRow(_ todo: Todo, compact: Bool = false) -> some View {
        HStack(spacing: 10) {
            Button {
                Task { await today.toggle(todo) }
            } label: {
                Image(systemName: todo.isDone ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(todo.isDone ? Palette.primary : Palette.muted)
            }
            .buttonStyle(.plain)
            .frame(width: 28, height: 28)

            VStack(alignment: .leading, spacing: 1) {
                Text(todo.text)
                    .font(compact ? Typo.meta : Typo.body)
                    .strikethrough(todo.isDone)
                    .foregroundStyle(todo.isDone ? Palette.muted : Palette.ink)
                // A step's due date is always its parent's — redundant clutter
                // repeated on every row, so compact rows drop it.
                if !compact, todo.due != nil || todo.isRepeating {
                    HStack(spacing: 6) {
                        if let due = todo.due { Text(due).font(Typo.mono(10)).foregroundStyle(dueTint(due, done: todo.isDone)) }
                        if todo.isRepeating { Image(systemName: "repeat").font(.system(size: 9)).foregroundStyle(Palette.muted) }
                    }
                }
            }
            Spacer()
            if !compact, !todo.isStep, todo.step_of == nil {
                Menu {
                    Button("Break into steps", systemImage: "list.bullet.indent") { Task { await today.breakdown(todo) } }
                    Button("Delete", systemImage: "trash", role: .destructive) { Task { await today.remove(todo) } }
                } label: {
                    Image(systemName: "ellipsis.circle").foregroundStyle(Palette.muted)
                }
            }
        }
        .frame(minHeight: compact ? 32 : 44)
        .swipeActions {
            if !compact {
                Button(role: .destructive) { Task { await today.remove(todo) } } label: { Label("Delete", systemImage: "trash") }
            }
        }
    }

    private func dueTint(_ due: String, done: Bool) -> Color {
        guard !done, due < TodayModel.isoDate(offsetDays: 0) else { return Palette.muted }
        return Palette.destructive
    }

    /// `done_at` is epoch milliseconds (the server's `Date.now()` convention);
    /// this is the one place on this screen that needs to turn one back into a
    /// local calendar day, so it is not worth a shared DateFormatter cache.
    private static func isoDate(fromMillis ms: Double) -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.timeZone = .current
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    // MARK: - Calendar

    private var calendarSection: some View {
        Section {
            if today.upcomingEvents.isEmpty {
                Text("Nothing on the calendar").font(Typo.meta).foregroundStyle(Palette.muted)
            }
            ForEach(today.upcomingEvents) { event in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(event.title).font(Typo.body)
                        Text(eventTimeLabel(event)).font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                    Spacer()
                    if event.isSubscribed {
                        Image(systemName: "icloud").font(.system(size: 12)).foregroundStyle(Palette.muted)
                    }
                }
                .swipeActions {
                    if !event.isSubscribed {
                        Button(role: .destructive) { Task { await today.removeEvent(event) } } label: { Label("Delete", systemImage: "trash") }
                    }
                }
            }
            Button("Add an event") { addingEvent = true }.foregroundStyle(Palette.accentInk)
        } header: { SectionLabel("Calendar") }
        .listRowBackground(Palette.card)
    }

    private func eventTimeLabel(_ event: CalEvent) -> String {
        if event.isAllDay { return String(event.start.prefix(10)) + " · all day" }
        return event.start.replacingOccurrences(of: "T", with: " ").prefix(16).description
    }

    private var addEventSheet: some View {
        NavigationStack {
            Form {
                TextField("Title", text: $newEventTitle)
                DatePicker("When", selection: $newEventDate)
            }
            .navigationTitle("Add event")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { addingEvent = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        let title = newEventTitle
                        let date = newEventDate
                        addingEvent = false
                        newEventTitle = ""
                        Task { await today.addEvent(title: title, start: date) }
                    }
                    .disabled(newEventTitle.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }

    // MARK: - News

    /// The briefing's two halves. Since the collector landed, these are the
    /// model's *picks* out of what it gathered — a pick is flagged `highlight`
    /// and sorted first, the same rank the web console gives it — and the whole
    /// day it picked from is one tap away in the archive.
    private func newsSection(kind: String, title: String, items: [BriefingItem], half: Half) -> some View {
        Group {
            if !items.isEmpty {
                let ordered = items.enumerated()
                    .sorted { ($0.element.highlight == true ? 0 : 1, $0.offset) < ($1.element.highlight == true ? 0 : 1, $1.offset) }
                    .map(\.element)
                Section {
                    ForEach(ordered, id: \.title) { item in newsRow(kind: kind, item: item, half: half) }
                } header: {
                    HStack {
                        SectionLabel(title)
                        Spacer()
                        let read = items.filter { today.briefing?.read.contains(itemKey(kind, $0.title)) ?? false }.count
                        Text("\(read) of \(items.count) read").font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                } footer: {
                    if half == .world { collectorFooter }
                }
                .listRowBackground(Palette.card)
            }
        }
    }

    /// Where the day's items came from, and the way into everything that did
    /// not make the cut. Only shown once the collector is the source — before
    /// that the briefing searched for these itself and there is no archive day
    /// behind them.
    @ViewBuilder
    private var collectorFooter: some View {
        if let news = today.briefing?.news {
            HStack(spacing: 4) {
                Text("Picked from \(news.tech + news.world) stories collected at \(String(format: "%02d", news.hour)):00.")
                Spacer()
            }
            .font(Typo.meta)
            .foregroundStyle(Palette.muted)
            .padding(.top, 4)
        }
    }

    private func newsRow(kind: String, item: BriefingItem, half: Half) -> some View {
        let key = itemKey(kind, item.title)
        let isRead = today.briefing?.read.contains(key) ?? false
        let savedId = today.savedId(forTitle: item.title)
        let mine = today.reaction(for: key)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 10) {
                Button {
                    Task { await today.markRead(key, read: !isRead) }
                } label: {
                    Image(systemName: briefSymbol(item.icon, fallback: "newspaper"))
                        .font(.system(size: 16))
                        .foregroundStyle(theme.mark)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isRead ? "Mark \(item.title) unread" : "Mark \(item.title) read")

                VStack(alignment: .leading, spacing: 3) {
                    if let urlStr = item.url, let url = URL(string: urlStr) {
                        Link(destination: url) {
                            HStack(spacing: 3) {
                                Text(item.title).font(Typo.text(15, weight: .semibold)).multilineTextAlignment(.leading)
                                Image(systemName: "arrow.up.right.square").font(.system(size: 10))
                            }
                        }
                    } else {
                        Text(item.title).font(Typo.text(15, weight: .semibold))
                    }
                    Text(item.why).font(Typo.secondary).foregroundStyle(Palette.ink.opacity(0.9))
                    Text(item.summary).font(Typo.meta).foregroundStyle(Palette.muted)
                    provenance(item: item, pick: item.highlight == true)
                }
            }

            // In words, not icons alone: a glyph that is secretly a toggle is
            // not a control anyone finds — the same rule the web's news rows
            // follow.
            HStack(spacing: 14) {
                Button(isRead ? "Read" : "Mark as read") { Task { await today.markRead(key, read: !isRead) } }
                    .buttonStyle(.plain)
                    .font(Typo.meta.weight(isRead ? .semibold : .regular))
                    .foregroundStyle(isRead ? theme.ink : Palette.muted)
                Button(savedId != nil ? "Saved" : "Save") { Task { await today.toggleSaved(item, half: half) } }
                    .buttonStyle(.plain)
                    .font(Typo.meta.weight(savedId != nil ? .semibold : .regular))
                    .foregroundStyle(savedId != nil ? theme.ink : Palette.muted)
                Spacer()
                Button {
                    Task { await today.react(item: key, title: item.title, reaction: 1) }
                } label: {
                    Image(systemName: mine == 1 ? "hand.thumbsup.fill" : "hand.thumbsup").font(.system(size: 13))
                }
                .buttonStyle(.plain)
                .foregroundStyle(mine == 1 ? theme.mark : Palette.muted)
                .accessibilityLabel("More like this")
                Button {
                    Task { await today.react(item: key, title: item.title, reaction: -1) }
                } label: {
                    Image(systemName: mine == -1 ? "hand.thumbsdown.fill" : "hand.thumbsdown").font(.system(size: 13))
                }
                .buttonStyle(.plain)
                .foregroundStyle(mine == -1 ? theme.mark : Palette.muted)
                .accessibilityLabel("Less like this")
            }
            .padding(.leading, 38)
        }
        .opacity(isRead ? 0.55 : 1)
        .padding(.vertical, 3)
    }

    /// "pick · source · lane" — the small print under an item. Every part is
    /// optional; before the collector existed none of it arrived at all.
    @ViewBuilder
    private func provenance(item: BriefingItem, pick: Bool) -> some View {
        let parts = [pick ? "pick" : nil, item.source, item.topic].compactMap { $0 }.filter { !$0.isEmpty }
        if !parts.isEmpty {
            Text(parts.joined(separator: " · "))
                .font(Typo.chip)
                .foregroundStyle(pick ? theme.ink : Palette.muted)
                .padding(.top, 1)
        }
    }

    // MARK: - Reflect

    @ViewBuilder
    private var reflectSection: some View {
        if let reflect = b?.reflect {
            let saved = today.briefing?.reflection?.answer ?? ""
            let dirty = reflectDraft.trimmingCharacters(in: .whitespacesAndNewlines) != saved.trimmingCharacters(in: .whitespacesAndNewlines)
            Section {
                if let reply = reflect.reply {
                    Text(reply).font(Typo.secondary).italic().foregroundStyle(theme.ink)
                }
                Text(reflect.prompt).font(Typo.text(16, weight: .medium))
                TextEditor(text: $reflectDraft)
                    .frame(minHeight: 80)
                    .font(Typo.body)
                    .scrollContentBackground(.hidden)
                    .background(Palette.secondary)
                    .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                HStack {
                    Text("Read by tomorrow's briefing, and by nothing else.").font(Typo.meta).foregroundStyle(Palette.muted)
                    Spacer()
                    Button(saved.isEmpty ? "Save" : "Update") { Task { await today.saveReflection(reflectDraft) } }
                        .buttonStyle(BriefFillStyle(theme: theme))
                        .disabled(!dirty)
                }
            } header: { SectionLabel("Reflect") }
            .listRowBackground(Palette.card)
            .onAppear { if reflectDraft.isEmpty { reflectDraft = saved } }
        }
    }

    // MARK: - Steering
    //
    // "Tell the briefing" — dated standing instructions, read newest-first by
    // every briefing prompt and by nothing else. This is the answer to "I told
    // it in a chat and it ignored me": a chat never reaches the briefing.

    private var steerSection: some View {
        Section {
            HStack(spacing: 8) {
                TextField("More on X, less on Y, I moved on from Z", text: $noteDraft, axis: .vertical)
                    .font(Typo.body)
                    .onSubmit { submitNote() }
                Button("Tell it") { submitNote() }
                    .buttonStyle(BriefFillStyle(theme: theme))
                    .disabled(noteDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            ForEach(today.notes) { note in
                HStack(alignment: .top, spacing: 8) {
                    Text(note.text).font(Typo.secondary).foregroundStyle(Palette.ink)
                    Spacer()
                    Text(String(note.date.suffix(5))).font(Typo.mono(11)).foregroundStyle(Palette.muted)
                }
                .swipeActions {
                    Button(role: .destructive) { Task { await today.deleteNote(note.id) } } label: {
                        Label("Delete", systemImage: "trash")
                    }
                }
            }
            if today.notes.isEmpty {
                Text("Nothing standing. Anything written here steers every briefing from tomorrow on.")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
            }
        } header: { SectionLabel("Tell the briefing") }
        .listRowBackground(Palette.card)
    }

    private func submitNote() {
        let text = noteDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        noteDraft = ""
        Task { await today.addNote(text) }
    }

    // MARK: - Progress

    @ViewBuilder
    private var progressSection: some View {
        if let p = today.briefing?.progress {
            let span = max(1, p.nextAt - p.levelFloor)
            let pct = Double(p.xp - p.levelFloor) / Double(span)
            Section {
                HStack {
                    Text("Level \(p.level)").font(Typo.h2)
                    Spacer()
                    Text("\(p.xp) xp").font(Typo.mono(12)).foregroundStyle(Palette.muted)
                }
                ProgressView(value: min(1, max(0, pct))).tint(theme.mark)
                Text("\(p.nextAt - p.xp) to next level" + (p.todayXp > 0 ? " · +\(p.todayXp) today" : ""))
                    .font(Typo.meta).foregroundStyle(Palette.muted)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 96))], spacing: 8) {
                    ForEach(p.badges) { badge in
                        VStack(spacing: 4) {
                            Image(systemName: briefSymbol(badge.icon, fallback: "trophy"))
                                .font(.system(size: 16))
                                .foregroundStyle(badge.earned ? theme.mark : Palette.muted)
                            Text(badge.name).font(Typo.chip).multilineTextAlignment(.center).foregroundStyle(badge.earned ? Palette.ink : Palette.muted)
                        }
                        .padding(8)
                        .frame(maxWidth: .infinity)
                        .background(badge.earned ? theme.wash : Palette.secondary)
                        .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                    }
                }
            } header: { SectionLabel("Progress") }
            .listRowBackground(Palette.card)
        }
    }
}

// MARK: - Helpers

/// A handful of the server's Phosphor icon names mapped to SF Symbols — not
/// exhaustive (Phosphor and SF Symbols are different icon sets), so anything
/// unmapped falls back to a sensible default rather than rendering nothing.
/// Shared with `NewsArchiveView`, which draws the same items from the archive.
func briefSymbol(_ name: String?, fallback: String) -> String {
    guard let name else { return fallback }
    let map: [String: String] = [
        "Rocket": "arrow.up.right.circle", "Brain": "brain", "Cpu": "cpu", "Code": "chevron.left.forwardslash.chevron.right",
        "Bug": "ladybug", "Lightning": "bolt.fill", "Sparkle": "sparkle", "Globe": "globe",
        "ChartLine": "chart.line.uptrend.xyaxis", "Buildings": "building.2", "Bank": "building.columns", "Scales": "scalemass",
        "Newspaper": "newspaper", "CloudRain": "cloud.rain", "Sun": "sun.max", "Wind": "wind",
        "Wrench": "wrench.and.screwdriver", "Package": "shippingbox", "ShieldCheck": "checkmark.shield", "Lock": "lock",
        "Database": "cylinder", "CloudArrowUp": "icloud.and.arrow.up", "Robot": "gearshape.2",
        "Flask": "testtube.2", "Compass": "safari", "MapPin": "mappin.circle", "Train": "tram", "Airplane": "airplane",
        "CurrencyDollar": "dollarsign.circle", "TrendUp": "chart.line.uptrend.xyaxis", "TrendDown": "chart.line.downtrend.xyaxis",
        "Books": "books.vertical", "GraduationCap": "graduationcap", "Handshake": "hands.clap", "Megaphone": "megaphone",
        "Fire": "flame", "Target": "target", "Trophy": "trophy", "Confetti": "party.popper",
    ]
    return map[name] ?? fallback
}

/// The day's named look — a small, independent colour table (not `Palette`,
/// which is the app's own light/dark/graphite/harbor system). Mirrors the 12
/// `[data-brief='name']` entries in `web/src/index.css`, dark AND light: the
/// web keeps `--brief` (the mid-tone dot/accent) fixed across modes and only
/// swaps `wash`/`ink`, so that's the shape here too — `brief` has one table,
/// `wash`/`ink` have two. An earlier version used the dark wash/ink
/// unconditionally, which meant light mode showed a near-black card with pale
/// text for every named theme; QA caught it (`TodayView.swift` review,
/// 2026-09-02). The model-made palette (`briefing.palette`) is decoded but not
/// rendered here — a scope cut for this pass; a named theme (the common case)
/// always looks right in both modes now.
///
/// `mark`/`onMark` finish that job. The web only ever puts `--brief` on a dot,
/// a ring or a progress fill and uses `--brief-ink` for every icon and every
/// word (`.brief-accent`); this screen had been tinting icons and buttons with
/// the mid-tone instead, which is invisible on a light card. Anything that has
/// to be read uses `mark`; only the decorative shapes keep `brief`.
struct BriefTheme {
    /// The day's mid-tone. Decorative only — a ring, a progress fill, a dot —
    /// and identical in both modes, exactly like the web's `--brief`.
    let brief: Color
    /// The hero card's ground (`--brief-wash`).
    let wash: Color
    /// Text and icons in the day's colour (`--brief-ink`): dark on a light
    /// ground, pale on a dark one.
    let ink: Color
    /// What the day's colour becomes when it has to be *read* — an icon on a
    /// white card, a filled button, a tick. `brief` is a pastel mid-tone: on a
    /// dark card it reads at 7:1, on a light one at barely 2:1, which is how
    /// light mode ended up with pale-blue icons on white and a white "Done" on
    /// a near-white pill. In light mode that role belongs to `ink`.
    let mark: Color
    /// The label colour on a solid `mark` fill — the far end of the ground, so
    /// it stays legible whichever mode picked `mark`.
    let onMark: Color

    private static let accent: [String: UInt32] = [
        "sunrise": 0xE2A35A, "ember": 0xD66C51, "forest": 0x65B38C, "monsoon": 0x60A5C7,
        "dusk": 0xA686CB, "frost": 0x6EBBC4, "saffron": 0xE99449, "indigo": 0x828CCE,
        "moss": 0x82AF64, "clay": 0xC38165, "tide": 0x54B6A9, "orchid": 0xC284C2,
    ]
    private static let dark: [String: (UInt32, UInt32)] = [
        "sunrise": (0x35291D, 0xEBBE84), "ember": (0x311F1C, 0xE59880), "forest": (0x1D2B25, 0x8DCEAB),
        "monsoon": (0x1C2930, 0x8BC2DA), "dusk": (0x272032, 0xC2A6DE), "frost": (0x1C292C, 0x95D5DA),
        "saffron": (0x32251B, 0xF0B275), "indigo": (0x1F2233, 0xA3A9E0), "moss": (0x222A1D, 0xA4C987),
        "clay": (0x2F221E, 0xD9A68C), "tide": (0x1A2827, 0x79CDBF), "orchid": (0x2D1F2E, 0xD7A2D5),
    ]
    private static let light: [String: (UInt32, UInt32)] = [
        "sunrise": (0xF7EBDE, 0x8B5518), "ember": (0xF6E4DF, 0x90341D), "forest": (0xE1EFE8, 0x285D42),
        "monsoon": (0xE1EEF4, 0x225B77), "dusk": (0xEDE6F4, 0x593286), "frost": (0xE2F1F3, 0x24646B),
        "saffron": (0xF9EADC, 0x934D10), "indigo": (0xE5E7F5, 0x2E3A8A), "moss": (0xE7EFE1, 0x3D5D28),
        "clay": (0xF4E7E2, 0x7C4127), "tide": (0xDFF1EF, 0x22625A), "orchid": (0xF3E7F3, 0x823582),
    ]

    static func named(_ name: String?, dark isDark: Bool) -> BriefTheme {
        let key = accent[name ?? ""] != nil ? (name ?? "") : "forest"
        let (w, i) = (isDark ? dark : light)[key]!
        let brief = Color(hex: accent[key]!)
        let ink = Color(hex: i)
        return BriefTheme(
            brief: brief,
            wash: Color(hex: w),
            ink: ink,
            mark: isDark ? brief : ink,
            onMark: isDark ? Palette.ground : Palette.card
        )
    }
}

/// A filled button in the day's colour.
///
/// Deliberately not `.borderedProminent`: that style paints its label white
/// whatever the tint is, so tinting it with `Palette.secondary` (a *surface*
/// colour) drew a white "Done" on a near-white pill the moment the app was in
/// light mode. Here the fill and the label are chosen as a pair, and `quiet`
/// names the settled state rather than leaving a caller to remember both.
struct BriefFillStyle: ButtonStyle {
    var quiet = false
    let theme: BriefTheme

    func makeBody(configuration: Configuration) -> some View {
        Filled(configuration: configuration, quiet: quiet, theme: theme)
    }

    /// A nested view, because `isEnabled` is an environment value and a
    /// `ButtonStyle` has no environment of its own to read it from — without
    /// this a disabled Save looked exactly like an enabled one. (Named
    /// `Filled` rather than `Body`: a nested `Body` is taken for the protocol's
    /// own associated type and stops the conformance resolving.)
    private struct Filled: View {
        let configuration: Configuration
        let quiet: Bool
        let theme: BriefTheme
        @Environment(\.isEnabled) private var isEnabled

        var body: some View {
            let fill = !isEnabled ? Palette.secondary : quiet ? Palette.secondary : theme.mark
            let ink = !isEnabled ? Palette.muted : quiet ? Palette.inkSecondary : theme.onMark
            configuration.label
                .font(Typo.text(15, weight: .semibold))
                .padding(.horizontal, 14)
                .frame(minHeight: 36)
                .background(fill)
                .foregroundStyle(ink)
                .clipShape(Capsule())
                .opacity(configuration.isPressed ? 0.75 : 1)
                .animation(Motion.easeFast, value: configuration.isPressed)
        }
    }
}

private struct ProgressRing: View {
    let pct: Double
    let tint: Color
    var size: CGFloat = 48

    var body: some View {
        ZStack {
            Circle().stroke(Palette.border, lineWidth: 4)
            Circle()
                .trim(from: 0, to: min(1, max(0, pct)))
                .stroke(tint, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text("\(Int(pct * 100))").font(Typo.mono(13, weight: .semibold)).foregroundStyle(Palette.ink)
        }
        .frame(width: size, height: size)
    }
}
