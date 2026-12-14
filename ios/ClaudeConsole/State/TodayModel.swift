import Foundation
import SwiftUI

/// Today: the morning briefing, todos, and the calendar — the same three
/// things `server/src/planner.ts` and `briefing.ts` serve to the web console's
/// TodayView, read through the same REST routes. No WebSocket wiring here: the
/// web store debounces `planner.changed`/`briefing.*` broadcasts to do exactly
/// what pull-to-refresh and post-mutation refetches do here more simply — a
/// deliberate scope cut for this first iOS pass, not an oversight.
@MainActor
final class TodayModel: ObservableObject {
    @Published var todos: [Todo] = []
    @Published var events: [CalEvent] = []
    @Published var briefing: BriefingState?
    @Published var loaded = false
    @Published var loading = false
    @Published var regenerating = false
    @Published var error: String?

    /// Same injection pattern as `FilePanelModel.api` — a closure, not a
    /// stored reference, so this always calls through the live, authenticated
    /// client `ConsoleModel` is currently holding rather than a stale copy.
    var api: (() -> APIClient?)?

    // MARK: - Derived (mirrors TodayView.tsx's client-side joins)

    var openTodos: [Todo] { todos.filter { !$0.isDone && $0.step_of == nil } }
    var doneTodos: [Todo] { todos.filter { $0.isDone && $0.step_of == nil } }

    func steps(of parentId: Int) -> [Todo] {
        todos.filter { $0.step_of == parentId }.sorted { ($0.step_no ?? 0) < ($1.step_no ?? 0) }
    }

    /// Once accepted, the quest's steps ARE todos — this finds the live rows
    /// rather than trusting the (possibly stale) copy inside `briefing.quest`.
    var questParent: Todo? {
        guard let title = briefing?.briefing?.quest?.title else { return nil }
        return todos.first { $0.source == "briefing" && $0.text == title && $0.step_of == nil }
    }

    var focusTodos: [Todo] {
        guard let b = briefing?.briefing else { return [] }
        let picked = b.focus.todoIds.compactMap { id in todos.first { $0.id == id } }
        if !picked.isEmpty { return picked }
        let today = Self.isoDate(offsetDays: 0)
        return Array(todos.filter { !$0.isDone && $0.step_of == nil && ($0.due ?? "9999") <= today }.prefix(3))
    }

    var upcomingEvents: [CalEvent] {
        let today = Self.isoDate(offsetDays: 0)
        return events.filter { ($0.end ?? $0.start).prefix(10) >= today }.sorted { $0.start < $1.start }
    }

    // MARK: - Load

    func refresh() async {
        loading = true
        async let t: () = loadTodos()
        async let e: () = loadEvents()
        async let b: () = loadBriefing()
        _ = await (t, e, b)
        loading = false
        loaded = true
    }

    func loadTodos() async {
        guard let api = api?() else { return }
        do { todos = try await api.todos() } catch { report(error) }
    }

    func loadEvents() async {
        guard let api = api?() else { return }
        do { events = try await api.events(from: Self.isoDate(offsetDays: -1), to: Self.isoDate(offsetDays: 30)) }
        catch { report(error) }
    }

    func loadBriefing() async {
        guard let api = api?() else { return }
        do { briefing = try await api.briefingToday() } catch { report(error) }
    }

    // MARK: - Todos

    func addTodo(_ text: String, due: String? = nil, priority: Int = 1, repeat repeatOption: Repeat = .none) async {
        guard let api = api?() else { return }
        do {
            let row = try await api.addTodo(text: text, due: due, priority: priority, repeat: repeatOption)
            todos.append(row)
        } catch { report(error) }
    }

    /// A repeating todo files its next occurrence server-side on completion
    /// (and removes it again on un-tick) — simplest correct move is a refetch
    /// rather than trying to reconstruct that locally.
    func toggle(_ todo: Todo) async {
        guard let api = api?() else { return }
        let wasDone = todo.isDone
        let previousDoneAt = todo.done_at
        if let idx = todos.firstIndex(where: { $0.id == todo.id }) {
            todos[idx].done = wasDone ? 0 : 1
            // The server stamps done_at itself; this optimistic guess only has to
            // hold until the real row comes back (or the request fails and it's
            // rolled back below) — without it, "done today" undercounted anything
            // ticked since the last full loadTodos().
            todos[idx].done_at = wasDone ? nil : Date().timeIntervalSince1970 * 1000
        }
        do {
            _ = try await api.updateTodo(todo.id, done: !wasDone)
            if todo.isRepeating { await loadTodos() }
        } catch {
            if let idx = todos.firstIndex(where: { $0.id == todo.id }) {
                todos[idx].done = wasDone ? 1 : 0
                todos[idx].done_at = previousDoneAt
            }
            report(error)
        }
    }

    func remove(_ todo: Todo) async {
        guard let api = api?() else { return }
        let backup = todos
        todos.removeAll { $0.id == todo.id || $0.step_of == todo.id }
        do { try await api.deleteTodo(todo.id) } catch { todos = backup; report(error) }
    }

    func breakdown(_ todo: Todo) async {
        guard let api = api?() else { return }
        do { _ = try await api.breakdownTodo(todo.id); await loadTodos() } catch { report(error) }
    }

    // MARK: - Calendar

    func addEvent(title: String, start: Date, end: Date? = nil, allDay: Bool = false) async {
        guard let api = api?() else { return }
        do {
            let row = try await api.addEvent(title: title, start: Self.isoDateTime(start), end: end.map(Self.isoDateTime), allDay: allDay)
            events.append(row)
        } catch { report(error) }
    }

    func removeEvent(_ event: CalEvent) async {
        guard let api = api?() else { return }
        let backup = events
        events.removeAll { $0.id == event.id }
        do { try await api.deleteEvent(event.id) } catch { events = backup; report(error) }
    }

    // MARK: - Briefing

    func regenerate() async {
        guard let api = api?() else { return }
        regenerating = true
        defer { regenerating = false }
        do { briefing = try await api.regenerateBriefing() } catch { report(error) }
        // The run itself continues after this returns; poll a few times for
        // the result rather than leaving "regenerating" showing indefinitely.
        for _ in 0..<20 {
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            await loadBriefing()
            if let s = briefing?.status, s == .ready || s == .failed { break }
        }
    }

    func markRead(_ item: String, read: Bool) async {
        guard let api = api?(), let date = briefing?.date else { return }
        let backup = briefing?.read ?? []
        if read { briefing?.read.append(item) } else { briefing?.read.removeAll { $0 == item } }
        do { try await api.markBriefingRead(item: item, read: read, date: date) }
        catch { briefing?.read = backup; report(error) }
    }

    func setQuest(accepted: Bool? = nil, done: Bool? = nil) async {
        guard let api = api?(), let title = briefing?.briefing?.quest?.title else { return }
        do {
            let r = try await api.setQuest(title: title, accepted: accepted, done: done)
            briefing?.quest = r.quest
            briefing?.streak = r.streak
            briefing?.done30 = r.done30
            if accepted == true { await loadTodos() }   // the parent + its steps just landed there
        } catch { report(error) }
    }

    func saveReflection(_ answer: String) async {
        guard let api = api?() else { return }
        do {
            let r = try await api.saveReflection(answer)
            briefing?.reflection = r.reflection
            briefing?.progress = r.progress   // a reflection earns XP — show it now, not on next reload
        } catch { report(error) }
    }

    /// Swap today's quest for one of the alternatives the model offered. The
    /// server answers with the whole briefing (the payload it just rewrote),
    /// so this replaces the state wholesale rather than patching the quest.
    func swapQuest(to title: String? = nil) async {
        guard let api = api?() else { return }
        do { briefing = try await api.swapQuest(to: title) } catch { report(error) }
    }

    // MARK: - Steering: "Tell the briefing"

    var notes: [BriefingNote] { briefing?.notes ?? [] }

    func addNote(_ text: String) async {
        guard let api = api?() else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do { briefing?.notes = try await api.addBriefingNote(trimmed).notes } catch { report(error) }
    }

    func deleteNote(_ id: Int) async {
        guard let api = api?() else { return }
        let backup = briefing?.notes ?? []
        briefing?.notes.removeAll { $0.id == id }
        do { briefing?.notes = try await api.deleteBriefingNote(id) } catch { briefing?.notes = backup; report(error) }
    }

    // MARK: - Taste: thumbs, and the reading list

    /// -1, 0 or 1. The same three values the server stores; 0 means "neither",
    /// which is also what tapping the current one again sends.
    func reaction(for item: String) -> Int { briefing?.reactions[item] ?? 0 }

    func react(item: String, title: String, reaction: Int) async {
        guard let api = api?(), let date = briefing?.date else { return }
        let backup = briefing?.reactions ?? [:]
        let next = self.reaction(for: item) == reaction ? 0 : reaction
        briefing?.reactions[item] = next
        do { briefing?.reactions = try await api.reactToBriefingItem(item: item, title: title, reaction: next, date: date) }
        catch { briefing?.reactions = backup; report(error) }
    }

    /// The reading-list id for a briefing item, if it is on the list. Keyed by
    /// the title slug the `tech:`/`world:`/`news:` keys all share, which is why
    /// an item saved from the archive shows as saved here too.
    func savedId(forTitle title: String) -> Int? { briefing?.saved[itemSlug(title)] }

    func toggleSaved(_ item: BriefingItem, half: Half) async {
        guard let api = api?(), let date = briefing?.date else { return }
        let slug = itemSlug(item.title)
        do {
            if let id = briefing?.saved[slug] {
                briefing?.saved.removeValue(forKey: slug)
                try await api.unsaveNews(id)
            } else {
                let r = try await api.saveNews(date: date, title: item.title, url: item.url, source: item.source,
                                               half: half, why: item.why, summary: item.summary, icon: item.icon)
                briefing?.saved[slug] = r.saved.id
            }
        } catch {
            report(error)
            await loadBriefing()
        }
    }

    // MARK: -

    private func report(_ error: Error) {
        self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
    }

    static func isoDate(offsetDays: Int) -> String {
        let day = Calendar.current.date(byAdding: .day, value: offsetDays, to: Date()) ?? Date()
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.timeZone = .current
        return f.string(from: day)
    }

    static func isoDateTime(_ date: Date) -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        f.timeZone = .current
        return f.string(from: date)
    }
}
