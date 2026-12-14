import SwiftUI

/// The news archive and the reading list — the iOS half of the web console's
/// `NewsView.tsx`. Reached from Today's toolbar, because the briefing is what
/// sends you here: it shows the model's picks, this shows everything they were
/// picked from.
///
/// Two modes behind one segmented control, exactly like the web:
///
///  · **Days** — one collected day at a time. Prev/next walk days that actually
///    exist (a gap of empty dates used to be a dead end), and All/Tech/World,
///    the lane chips, search and "hide read" narrow it.
///  · **Saved** — the reading list, newest first, outliving the day each item
///    came from.
///
/// Rows carry their actions in words at rest — "Mark as read", "Save" — for the
/// same reason the web's do: a glyph that is secretly a toggle is not a control
/// anyone finds.
struct NewsArchiveView: View {
    @ObservedObject private var news: NewsModel
    @State private var half: HalfFilter = .all
    @State private var topic: String?
    @State private var query = ""
    @State private var hideRead = UserDefaults.standard.bool(forKey: "cc.news.hideRead")
    @State private var showMarkdown = false

    init(news: NewsModel) { _news = ObservedObject(wrappedValue: news) }

    enum HalfFilter: String, CaseIterable, Identifiable {
        case all, tech, world
        var id: String { rawValue }
        var label: String { self == .all ? "All" : self == .tech ? "Tech" : "World" }
        func matches(_ h: Half) -> Bool { self == .all || rawValue == h.rawValue }
    }

    var body: some View {
        List {
            modeSwitcher
            if let error = news.error {
                Section {
                    Banner(kind: .error, text: error, action: ("Dismiss", { news.error = nil }))
                }
                .listRowBackground(Palette.ground)
            }
            switch news.mode {
            case .days: daysBody
            case .saved: savedBody
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle("News")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Search this list")
        .refreshable { await news.refresh() }
        .task { if news.archive.isEmpty { await news.refresh() } }
        .onChange(of: news.mode) { _, mode in
            if mode == .saved, !news.savedLoaded { Task { await news.loadSaved() } }
        }
        .onChange(of: hideRead) { _, on in UserDefaults.standard.set(on, forKey: "cc.news.hideRead") }
    }

    private var modeSwitcher: some View {
        Picker("News section", selection: $news.mode) {
            ForEach(NewsModel.Mode.allCases) { m in Text(m.label).tag(m) }
        }
        .pickerStyle(.segmented)
        .listRowInsets(EdgeInsets())
        .padding(.vertical, 4)
        .listRowBackground(Palette.ground)
    }

    // MARK: - Days

    @ViewBuilder
    private var daysBody: some View {
        Section {
            HStack {
                Button {
                    if let older = news.olderDate { Task { await news.open(older) } }
                } label: { Image(systemName: "chevron.left") }
                    .buttonStyle(.plain)
                    .disabled(news.olderDate == nil)
                    .foregroundStyle(news.olderDate == nil ? Palette.muted : Palette.accentInk)
                    .accessibilityLabel("Older day")
                Spacer()
                VStack(spacing: 1) {
                    Text(Self.dayLabel(news.date)).font(Typo.text(15, weight: .semibold))
                    if let payload = news.day?.day {
                        Text("\(payload.tech.count) tech · \(payload.world.count) world")
                            .font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                }
                Spacer()
                Button {
                    if let newer = news.newerDate { Task { await news.open(newer) } }
                } label: { Image(systemName: "chevron.right") }
                    .buttonStyle(.plain)
                    .disabled(news.newerDate == nil)
                    .foregroundStyle(news.newerDate == nil ? Palette.muted : Palette.accentInk)
                    .accessibilityLabel("Newer day")
            }
            .frame(minHeight: 40)

            filterChips

            if news.running || news.collecting {
                HStack(spacing: 8) {
                    ProgressView()
                    Text("Collecting — a run is a dozen searches, so this takes a few minutes.")
                        .font(Typo.meta).foregroundStyle(Palette.muted)
                }
            } else if news.day?.exists == false {
                VStack(alignment: .leading, spacing: 8) {
                    Text(news.isToday ? "Nothing collected yet today." : "Nothing was collected on this day.")
                        .font(Typo.secondary).foregroundStyle(Palette.muted)
                    if news.isToday {
                        Button("Collect now") { Task { await news.collect() } }
                            .buttonStyle(.borderedProminent)
                    }
                }
            } else if news.isToday {
                Button("Top up today") { Task { await news.collect(force: true) } }
                    .font(Typo.meta)
                    .foregroundStyle(Palette.accentInk)
            }
            if let error = news.day?.run?.error, !error.isEmpty {
                Banner(kind: .warning, text: error)
            }
        }
        .listRowBackground(Palette.card)

        let rows = filtered(news.dayRows)
        Section {
            if rows.isEmpty, news.day?.exists == true {
                Text(hideRead ? "Everything here is read." : "Nothing matches those filters.")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
            }
            ForEach(rows) { row in newsRow(row) }
        } header: {
            HStack {
                SectionLabel("Stories")
                Spacer()
                Text("\(news.dayRows.filter(\.read).count) of \(news.dayRows.count) read")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
            }
        }
        .listRowBackground(Palette.card)

        // The day's own file, as written — the archive of record, not a
        // re-rendering of the JSON.
        if let markdown = news.day?.markdown, !markdown.isEmpty {
            Section {
                DisclosureGroup(isExpanded: $showMarkdown) {
                    MarkdownText(text: markdown)
                        .padding(.vertical, 4)
                } label: {
                    Text("The day's file").font(Typo.meta).foregroundStyle(Palette.muted)
                }
            }
            .listRowBackground(Palette.card)
        }
    }

    private var filterChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(HalfFilter.allCases) { f in
                    chip(f.label, on: half == f) { half = f }
                }
                chip("Hide read", on: hideRead) { hideRead.toggle() }
                ForEach(news.topics, id: \.self) { t in
                    chip(t, on: topic == t) { topic = topic == t ? nil : t }
                }
            }
            .padding(.vertical, 2)
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 0))
    }

    private func chip(_ text: String, on: Bool, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            Text(text)
                .font(Typo.chip)
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(on ? Palette.accent : Palette.secondary)
                .foregroundStyle(on ? Palette.accentInk : Palette.inkSecondary)
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Saved

    @ViewBuilder
    private var savedBody: some View {
        let rows = filtered(news.savedRows)
        Section {
            if !news.savedLoaded {
                HStack { ProgressView(); Text("Loading").font(Typo.meta).foregroundStyle(Palette.muted) }
            } else if rows.isEmpty {
                Text(news.saved.isEmpty ? "Nothing saved yet. \"Save\" on any story keeps it here." : "Nothing matches those filters.")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
            }
            ForEach(rows) { row in newsRow(row, showDate: true) }
        } header: {
            HStack {
                SectionLabel("Reading list")
                Spacer()
                Text("\(news.saved.count) saved").font(Typo.meta).foregroundStyle(Palette.muted)
            }
        }
        .listRowBackground(Palette.card)
    }

    // MARK: - Rows

    private func filtered(_ rows: [NewsModel.Row]) -> [NewsModel.Row] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let kept = rows.filter { row in
            guard half.matches(row.half) else { return false }
            if let topic, row.topic != topic { return false }
            if hideRead, row.read { return false }
            guard !q.isEmpty else { return true }
            return [row.title, row.why ?? "", row.summary ?? "", row.source ?? ""]
                .contains { $0.lowercased().contains(q) }
        }
        // Read rows sink, so the eye lands on new material without anything
        // disappearing — the web's rule, and the reason "hide read" is separate.
        return kept.enumerated().sorted { ($0.element.read ? 1 : 0, $0.offset) < ($1.element.read ? 1 : 0, $1.offset) }.map(\.element)
    }

    private func newsRow(_ row: NewsModel.Row, showDate: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: briefSymbol(row.icon, fallback: "newspaper"))
                    .font(.system(size: 16))
                    .foregroundStyle(Palette.accentInk)
                    .frame(width: 28, height: 28)
                VStack(alignment: .leading, spacing: 3) {
                    if let urlStr = row.url, let url = URL(string: urlStr) {
                        Link(destination: url) {
                            HStack(spacing: 3) {
                                Text(row.title).font(Typo.text(15, weight: .semibold)).multilineTextAlignment(.leading)
                                Image(systemName: "arrow.up.right.square").font(.system(size: 10))
                            }
                        }
                    } else {
                        Text(row.title).font(Typo.text(15, weight: .semibold))
                    }
                    if let why = row.why, !why.isEmpty {
                        Text(why).font(Typo.secondary).foregroundStyle(Palette.ink.opacity(0.9))
                    }
                    if let summary = row.summary, !summary.isEmpty {
                        Text(summary).font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                    let parts = [showDate ? Self.dayLabel(row.date, short: true) : nil, row.source, row.topic]
                        .compactMap { $0 }.filter { !$0.isEmpty }
                    if !parts.isEmpty {
                        Text(parts.joined(separator: " · ")).font(Typo.chip).foregroundStyle(Palette.muted)
                    }
                }
            }
            HStack(spacing: 14) {
                Button(row.read ? "Read" : "Mark as read") { Task { await news.markRead(row, read: !row.read) } }
                    .buttonStyle(.plain)
                    .font(Typo.meta.weight(row.read ? .semibold : .regular))
                    .foregroundStyle(row.read ? Palette.accentInk : Palette.muted)
                Button(row.savedId != nil ? "Saved" : "Save") { Task { await news.toggleSaved(row) } }
                    .buttonStyle(.plain)
                    .font(Typo.meta.weight(row.savedId != nil ? .semibold : .regular))
                    .foregroundStyle(row.savedId != nil ? Palette.accentInk : Palette.muted)
                Spacer()
            }
            .padding(.leading, 38)
        }
        .opacity(row.read ? 0.55 : 1)
        .padding(.vertical, 3)
    }

    // MARK: -

    private static func dayLabel(_ iso: String, short: Bool = false) -> String {
        let parse = DateFormatter()
        parse.dateFormat = "yyyy-MM-dd"
        parse.timeZone = .current
        guard let date = parse.date(from: iso) else { return iso }
        let out = DateFormatter()
        out.dateFormat = short ? "d MMM" : "EEEE, d MMMM"
        out.timeZone = .current
        return out.string(from: date)
    }
}
