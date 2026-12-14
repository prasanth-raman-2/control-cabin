import SwiftUI

/// Assistant prose. Three rules from the design carry the weight here:
///
///  · code never soft-wraps — it pans horizontally inside its own block, and the
///    block never widens its parent card;
///  · inline code that reads like a path becomes a tap target that opens the file
///    sheet, because that is how you get from "I edited ws.ts" to seeing ws.ts;
///  · block structure is structure. `AttributedString(markdown:)` only ever
///    interprets *inline* syntax, so headings, lists, quotes, rules and tables
///    came through as literal "#" and "-" in a single run-on paragraph. The
///    parser below splits those out; the inline pass then runs per block.
struct MarkdownText: View {
    let text: String
    var onOpenPath: ((String) -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(MarkdownBlock.parse(text).enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
    }

    @ViewBuilder
    private func view(for block: MarkdownBlock) -> some View {
        switch block {
        case .paragraph(let value):
            prose(value)

        case .heading(let value, let level):
            prose(value)
                .font(Typo.display(Self.headingSize(level)))
                .padding(.top, level <= 2 ? 6 : 2)

        case .rule:
            Rectangle().fill(Palette.border).frame(height: 1).padding(.vertical, 2)

        case .quote(let value):
            HStack(alignment: .top, spacing: 10) {
                Rectangle().fill(Palette.border).frame(width: 3)
                prose(value).foregroundStyle(Palette.muted)
            }
            .fixedSize(horizontal: false, vertical: true)

        case .list(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(item.marker)
                            .font(Typo.body)
                            .foregroundStyle(Palette.muted)
                            .monospacedDigit()
                        prose(item.text)
                    }
                    .padding(.leading, CGFloat(item.depth) * 18)
                }
            }

        case .code(let value, let language):
            // A ```mermaid fence is a picture, not a listing — same rule as the
            // web console's `pre` override. `MermaidDiagram` falls back to this
            // very block for anything that will not parse.
            if language?.lowercased() == "mermaid" {
                MermaidDiagram(source: value)
            } else {
                CodeBlock(code: value, language: language)
            }

        case .table(let header, let rows):
            TableBlock(header: header, rows: rows, prose: prose)
        }
    }

    /// One block of inline markdown, with the path chips and link handling.
    private func prose(_ value: String) -> some View {
        Text(attributed(value))
            .font(Typo.body)
            .foregroundStyle(Palette.ink)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == "ccfile" else { return .systemAction }
                onOpenPath?(url.absoluteString.replacingOccurrences(of: "ccfile://", with: ""))
                return .handled
            })
    }

    private static func headingSize(_ level: Int) -> CGFloat {
        switch level {
        case 1: return 24
        case 2: return 20
        case 3: return 17
        default: return 15
        }
    }

    private func attributed(_ value: String) -> AttributedString {
        var string = (try? AttributedString(
            markdown: value,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(value)

        for run in string.runs {
            let isCode = run.inlinePresentationIntent?.contains(.code) ?? false
            guard isCode else { continue }
            let raw = String(string[run.range].characters)
            string[run.range].font = Typo.mono(14)
            if PathHeuristic.looksLikePath(raw) {
                string[run.range].foregroundColor = Palette.accentInk
                string[run.range].underlineStyle = .single
                string[run.range].link = URL(string: "ccfile://\(raw)")
            } else {
                string[run.range].foregroundColor = Palette.highlight
            }
        }
        return string
    }
}

/// A markdown table, which is the one block that cannot be a single `Text`.
/// Wide ones pan rather than squeezing the column to nothing.
private struct TableBlock<Prose: View>: View {
    let header: [String]
    let rows: [[String]]
    let prose: (String) -> Prose

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 0) {
                row(header, isHeader: true)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, cells in
                    Divider().overlay(Palette.border)
                    row(cells, isHeader: false)
                }
            }
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).stroke(Palette.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
        }
    }

    private func row(_ cells: [String], isHeader: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                if index > 0 { Divider().overlay(Palette.border) }
                prose(cell)
                    .font(isHeader ? Typo.bodyEmphasis : Typo.body)
                    .frame(minWidth: 90, alignment: .leading)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
            }
        }
        .background(isHeader ? Palette.card : Color.clear)
    }
}

struct MarkdownListItem {
    let marker: String
    let text: String
    let depth: Int
}

enum MarkdownBlock {
    case paragraph(String)
    case heading(String, Int)
    case quote(String)
    case list([MarkdownListItem])
    case rule
    case code(String, String?)
    case table(header: [String], rows: [[String]])

    private static let bulletPattern = /^(\s*)([-*+])\s+(.*)$/
    private static let orderedPattern = /^(\s*)(\d{1,3})[.)]\s+(.*)$/
    private static let headingPattern = /^(#{1,6})\s+(.*)$/
    private static let rulePattern = /^\s*([-*_])(\s*\1){2,}\s*$/
    private static let quotePattern = /^\s{0,3}>\s?(.*)$/
    /// `| --- | :--: |` — the row that makes the line above it a header.
    private static let dividerPattern = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/

    static func parse(_ text: String) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []
        var quoted: [String] = []
        var items: [MarkdownListItem] = []
        var code: String?
        var language: String?

        func flushParagraph() {
            let joined = paragraph.joined(separator: "\n")
            if !joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                blocks.append(.paragraph(joined))
            }
            paragraph = []
        }
        func flushList() {
            if !items.isEmpty { blocks.append(.list(items)); items = [] }
        }
        func flushQuote() {
            let joined = quoted.joined(separator: "\n")
            if !joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                blocks.append(.quote(joined))
            }
            quoted = []
        }
        func flushAll() { flushParagraph(); flushList(); flushQuote() }

        let lines = text.components(separatedBy: "\n")
        var index = 0
        while index < lines.count {
            let line = lines[index]
            defer { index += 1 }

            // Fenced code first: nothing inside it is markdown.
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                if code == nil {
                    flushAll()
                    code = ""
                    let tag = line.trimmingCharacters(in: .whitespaces).dropFirst(3).trimmingCharacters(in: .whitespaces)
                    language = tag.isEmpty ? nil : tag
                } else {
                    blocks.append(.code(code ?? "", language))
                    code = nil
                    language = nil
                }
                continue
            }
            if code != nil {
                code! += (code!.isEmpty ? "" : "\n") + line
                continue
            }

            if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                flushAll()
                continue
            }
            if (try? rulePattern.wholeMatch(in: line)) != nil {
                flushAll()
                blocks.append(.rule)
                continue
            }
            if let match = try? headingPattern.wholeMatch(in: line) {
                flushAll()
                blocks.append(.heading(String(match.2), match.1.count))
                continue
            }
            if let match = try? quotePattern.wholeMatch(in: line) {
                flushParagraph(); flushList()
                quoted.append(String(match.1))
                continue
            }
            // A table needs its divider row to be a table at all.
            if line.contains("|"), index + 1 < lines.count,
               (try? dividerPattern.wholeMatch(in: lines[index + 1])) != nil,
               lines[index + 1].contains("-") {
                flushAll()
                let header = cells(of: line)
                var rows: [[String]] = []
                var cursor = index + 2
                while cursor < lines.count, lines[cursor].contains("|") {
                    rows.append(cells(of: lines[cursor]))
                    cursor += 1
                }
                blocks.append(.table(header: header, rows: rows))
                index = cursor - 1
                continue
            }
            if let match = try? bulletPattern.wholeMatch(in: line) {
                flushParagraph(); flushQuote()
                items.append(MarkdownListItem(marker: "•", text: String(match.3),
                                              depth: depth(of: String(match.1))))
                continue
            }
            if let match = try? orderedPattern.wholeMatch(in: line) {
                flushParagraph(); flushQuote()
                items.append(MarkdownListItem(marker: "\(match.2).", text: String(match.3),
                                              depth: depth(of: String(match.1))))
                continue
            }
            // A plain line under a list item is that item's continuation, not a
            // new paragraph — otherwise wrapped bullets broke into fragments.
            if !items.isEmpty, line.hasPrefix(" ") || line.hasPrefix("\t") {
                let last = items.removeLast()
                items.append(MarkdownListItem(
                    marker: last.marker,
                    text: last.text + " " + line.trimmingCharacters(in: .whitespaces),
                    depth: last.depth
                ))
                continue
            }
            flushList(); flushQuote()
            paragraph.append(line)
        }

        if let code { blocks.append(.code(code, language)) }
        flushAll()
        return blocks
    }

    /// Two spaces (or one tab) per level, which is what every generator emits.
    private static func depth(of indent: String) -> Int {
        let spaces = indent.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        return min(3, spaces / 2)
    }

    private static func cells(of line: String) -> [String] {
        var trimmed = line.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("|") { trimmed.removeFirst() }
        if trimmed.hasSuffix("|") { trimmed.removeLast() }
        return trimmed.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }
}

struct CodeBlock: View {
    let code: String
    var language: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let language {
                Text(language).font(Typo.mono(10)).foregroundStyle(Palette.muted)
            }
            ScrollView(.horizontal, showsIndicators: true) {
                Text(code)
                    .font(Typo.mono(12.5))
                    .foregroundStyle(Palette.inkSecondary)
                    .textSelection(.enabled)
                    .padding(10)
            }
            .background(Palette.terminalGround)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).stroke(Palette.border, lineWidth: 1))
        }
    }
}

enum PathHeuristic {
    /// The same shape the web console is willing to turn into a chip.
    static func looksLikePath(_ text: String) -> Bool {
        guard text.hasPrefix("/") || text.hasPrefix("~/") else { return false }
        guard !text.contains(" ") else { return false }
        return text.contains(".") || text.hasPrefix("~/") || text.hasPrefix("/tmp") || text.hasPrefix("/home")
    }
}
