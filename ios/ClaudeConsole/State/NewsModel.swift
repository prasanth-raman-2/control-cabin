import Foundation
import SwiftUI

/// The news collector's archive and reading list — the same two modes the web
/// console's `NewsView.tsx` puts behind one segmented control, read through the
/// same `/api/news/*` routes (`server/src/news.ts`).
///
/// The briefing *curates*; this is what it curated from. Days is the archive of
/// record (one file per day, written at `[news] hour`), Saved is a queue that
/// outlives the day an item was collected on. Read marks land in the same table
/// as the briefing's under `news:` keys, so ticking one here counts toward the
/// same badges — which is also why the slug has to match to the character (see
/// `itemSlug`).
///
/// Like `TodayModel`, this refetches rather than listening: no `news.*`
/// WebSocket wiring, so another device collecting a day shows up on the next
/// pull-to-refresh.
@MainActor
final class NewsModel: ObservableObject {
    enum Mode: String, CaseIterable, Identifiable {
        case days, saved
        var id: String { rawValue }
        var label: String { self == .days ? "Days" : "Saved" }
    }

    @Published var mode: Mode = .days
    @Published var date: String = TodayModel.isoDate(offsetDays: 0)
    @Published var day: NewsDay?
    @Published var archive: [NewsArchiveEntry] = []
    @Published var status: NewsStatus?
    @Published var saved: [SavedNewsItem] = []
    @Published var savedLoaded = false
    @Published var loading = false
    @Published var collecting = false
    @Published var error: String?

    var api: (() -> APIClient?)?

    // MARK: - Derived

    /// The archive comes back newest-first, so "older" is the next entry after
    /// this date and "newer" is the last one before it. Both walk only days
    /// that exist — stepping one calendar day at a time through a gap of empty
    /// dates is how the web version used to dead-end.
    var olderDate: String? { archive.first { $0.date < date }?.date }
    var newerDate: String? { archive.last { $0.date > date }?.date }

    var isToday: Bool { date == (status?.today ?? TodayModel.isoDate(offsetDays: 0)) }
    var running: Bool { day?.running == true || (status?.running == true && status?.today == date) }

    /// Both lists render the same row, so both produce the same shape.
    struct Row: Identifiable, Equatable {
        let key: String
        let slug: String
        let date: String
        let title: String
        var url: String?
        var source: String?
        let half: Half
        var why: String?
        var summary: String?
        var icon: String?
        var topic: String?
        var read: Bool
        var savedId: Int?
        var savedAt: Double?
        var id: String { "\(date)/\(slug)" }
    }

    var dayRows: [Row] {
        guard let day, let payload = day.day else { return [] }
        return (payload.tech + payload.world).map { item in
            let slug = itemSlug(item.title)
            let key = itemKey("news", item.title)
            return Row(key: key, slug: slug, date: day.date, title: item.title, url: item.url, source: item.source,
                       half: item.half, why: item.why, summary: item.summary, icon: item.icon, topic: item.topic,
                       read: day.read.contains(key), savedId: day.saved[slug])
        }
    }

    var savedRows: [Row] {
        saved.map { x in
            Row(key: "news:\(x.item)", slug: x.item, date: x.date, title: x.title, url: x.url, source: x.source,
                half: x.half, why: x.why, summary: x.summary, icon: x.icon, topic: nil, read: x.isRead,
                savedId: x.id, savedAt: x.saved_at)
        }
    }

    /// Every lane the day was gathered in, for the topic filter.
    var topics: [String] {
        var seen: [String] = []
        for row in dayRows {
            if let t = row.topic, !t.isEmpty, !seen.contains(t) { seen.append(t) }
        }
        return seen
    }

    // MARK: - Load

    func refresh() async {
        loading = true
        defer { loading = false }
        async let s: () = loadStatus()
        async let a: () = loadArchive()
        async let d: () = loadDay(date)
        _ = await (s, a, d)
        if mode == .saved || savedLoaded { await loadSaved() }
    }

    func loadStatus() async {
        guard let api = api?() else { return }
        do { status = try await api.newsStatus() } catch { report(error) }
    }

    func loadArchive() async {
        guard let api = api?() else { return }
        do { archive = try await api.newsArchive().entries } catch { report(error) }
    }

    func loadDay(_ date: String) async {
        guard let api = api?() else { return }
        do { day = try await api.newsDay(date) } catch { report(error) }
    }

    func loadSaved() async {
        guard let api = api?() else { return }
        do {
            saved = try await api.savedNews()
            savedLoaded = true
        } catch { report(error) }
    }

    func open(_ date: String) async {
        self.date = date
        day = nil
        await loadDay(date)
    }

    /// Runs a collection now. The server answers as soon as the run *starts*,
    /// so this polls for the result the same way `TodayModel.regenerate` does —
    /// a collection is a dozen model calls with web search and takes minutes.
    func collect(force: Bool = false) async {
        guard let api = api?() else { return }
        collecting = true
        defer { collecting = false }
        do { _ = try await api.collectNews(date: date, force: force) } catch { report(error); return }
        for _ in 0..<40 {
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            await loadDay(date)
            await loadStatus()
            if !running { break }
        }
        await loadArchive()
    }

    // MARK: - Row actions

    func markRead(_ row: Row, read: Bool) async {
        guard let api = api?() else { return }
        apply(to: row) { $0.read = read }
        do { _ = try await api.markNewsRead(date: row.date, item: row.key, read: read) }
        catch {
            apply(to: row) { $0.read = !read }
            report(error)
        }
    }

    func toggleSaved(_ row: Row) async {
        guard let api = api?() else { return }
        do {
            if let id = row.savedId {
                try await api.unsaveNews(id)
                saved.removeAll { $0.id == id }
                if day?.date == row.date { day?.saved.removeValue(forKey: row.slug) }
            } else {
                let r = try await api.saveNews(date: row.date, title: row.title, url: row.url, source: row.source,
                                               half: row.half, why: row.why, summary: row.summary, icon: row.icon)
                if day?.date == row.date { day?.saved[row.slug] = r.saved.id }
                if savedLoaded, !saved.contains(where: { $0.id == r.saved.id }) { saved.insert(r.saved, at: 0) }
            }
        } catch { report(error) }
    }

    /// Read state lives in two places at once — the day payload and the saved
    /// row — and a story can be on screen in both. Patch whichever holds it.
    private func apply(to row: Row, _ change: (inout Row) -> Void) {
        var copy = row
        change(&copy)
        if day?.date == row.date {
            if copy.read { if !(day?.read.contains(row.key) ?? true) { day?.read.append(row.key) } }
            else { day?.read.removeAll { $0 == row.key } }
        }
        if let idx = saved.firstIndex(where: { $0.item == row.slug && $0.date == row.date }) {
            saved[idx] = SavedNewsItem(
                id: saved[idx].id, date: saved[idx].date, item: saved[idx].item, title: saved[idx].title,
                url: saved[idx].url, source: saved[idx].source, half: saved[idx].half, why: saved[idx].why,
                summary: saved[idx].summary, icon: saved[idx].icon, saved_at: saved[idx].saved_at,
                read: copy.read ? 1 : 0
            )
        }
    }

    private func report(_ error: Error) {
        self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
    }
}
