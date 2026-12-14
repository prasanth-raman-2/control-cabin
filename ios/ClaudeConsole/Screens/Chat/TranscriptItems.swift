import SwiftUI

/// C1 — the settled transcript. Every item type the stream can produce has a
/// shape here; nothing falls through to a blank row.
struct TranscriptItemView: View {
    let item: ChatItem
    var density: TranscriptDensity = .summary
    var onOpenPath: (String) -> Void

    var body: some View {
        switch item {
        case .user(_, let text, let queued):
            UserBubble(text: text, queued: queued)
        case .assistant(_, let text):
            MarkdownText(text: text, onOpenPath: onOpenPath)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .thinking(_, let text):
            ThinkingBlock(text: text)
        case .tool(let call):
            ToolCardView(call: call, density: density, onOpenPath: onOpenPath)
        case .notice(_, let text):
            Banner(kind: .info, text: text)
        case .harness(_, let text):
            HarnessNotice(text: text)
        case .turnFooter(_, let seconds, let cost):
            TurnFooter(seconds: seconds, cost: cost)
        }
    }
}

/// §15 Q3, answered: summary + expand on the phone, everything on iPad.
enum TranscriptDensity { case summary, full }

struct UserBubble: View {
    let text: String
    var queued: Bool

    var body: some View {
        HStack {
            Spacer(minLength: 40)
            VStack(alignment: .trailing, spacing: 4) {
                Text(text)
                    .font(Typo.body)
                    .foregroundStyle(Palette.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Palette.secondary)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                if queued {
                    Text("queued — sends when this turn finishes")
                        .font(Typo.mono(10)).foregroundStyle(Palette.highlight)
                }
            }
        }
    }
}

struct ThinkingBlock: View {
    let text: String
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(Motion.easeFast) { expanded.toggle() } } label: {
                HStack(spacing: 6) {
                    Text(expanded ? "Thinking" : "Thought for a moment")
                        .font(Typo.display(13, weight: .regular)).italic()
                    Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.system(size: 10))
                }
                .foregroundStyle(Palette.muted)
                .frame(minHeight: 34)
            }
            .buttonStyle(.plain)
            if expanded {
                Text(text)
                    .font(Typo.secondary)
                    .foregroundStyle(Palette.muted)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { Rectangle().fill(Palette.border).frame(width: 2) }
            }
        }
    }
}

/// Harness-injected system text — a compact grey chip, never an error.
struct HarnessNotice: View {
    let text: String
    var body: some View {
        Text(text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
                 .trimmingCharacters(in: .whitespacesAndNewlines))
            .font(Typo.meta)
            .foregroundStyle(Palette.muted)
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Palette.secondary.opacity(0.6))
            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
    }
}

struct TurnFooter: View {
    let seconds: Double
    let cost: Double

    var body: some View {
        HStack(spacing: 8) {
            Rectangle().fill(Palette.border).frame(height: 1)
            Text(String(format: "turn done · %.0fs · $%.4f", seconds, cost))
                .font(Typo.mono(11))
                .foregroundStyle(Palette.muted)
                .fixedSize()
            Rectangle().fill(Palette.border).frame(height: 1)
        }
        .padding(.vertical, 4)
    }
}

/// C3 · the tool card. Collapsed it is one line: status, tool, target. Expanded
/// it shows input and result, and hands off to the file panel.
struct ToolCardView: View {
    let call: ToolCall
    var density: TranscriptDensity
    var onOpenPath: (String) -> Void
    @State private var expanded = false

    private var path: String? {
        let candidate = call.input["file_path"] ?? call.input["notebook_path"] ?? call.input["path"]
        guard let candidate, !candidate.isEmpty else { return nil }
        return candidate
    }

    var body: some View {
        CardSurface(padding: 0, borderColor: call.isError ? Palette.destructive.opacity(0.5) : Palette.border) {
            VStack(alignment: .leading, spacing: 0) {
                Button { withAnimation(Motion.easeFast) { expanded.toggle() } } label: {
                    HStack(spacing: 10) {
                        StatusDot(state: call.state)
                        Text(ToolPresentation.displayName(call.name))
                            .font(Typo.text(14, weight: .semibold)).foregroundStyle(Palette.ink)
                        Text(call.summary)
                            .font(Typo.mono(12))
                            .foregroundStyle(Palette.muted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Spacer(minLength: 4)
                        if call.subCount > 0 {
                            Text("\(call.subCount) subagent events")
                                .font(Typo.mono(10)).foregroundStyle(Palette.accentInk)
                        }
                        Image(systemName: expanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 11)).foregroundStyle(Palette.muted)
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(call.name), \(call.summary), \(call.state.label)")

                if expanded || density == .full {
                    VStack(alignment: .leading, spacing: 12) {
                        if !call.input.isEmpty {
                            labelled("Input") {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    Text(call.input.sorted(by: { $0.key < $1.key })
                                            .map { "\($0.key): \($0.value)" }
                                            .joined(separator: "\n"))
                                        .font(Typo.mono(11.5))
                                        .foregroundStyle(Palette.inkSecondary)
                                }
                            }
                        }
                        if let result = call.result, !result.isEmpty {
                            labelled(call.isError ? "Result · failed" : "Result") {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    Text(result.count > 4000
                                         ? String(result.prefix(4000)) + "\n… (truncated)"
                                         : result)
                                        .font(Typo.mono(11.5))
                                        .foregroundStyle(call.isError ? Palette.destructive : Palette.inkSecondary)
                                }
                            }
                        }
                        if let path {
                            HStack(spacing: 10) {
                                SecondaryButton(title: "Open in file panel", height: 40) { onOpenPath(path) }
                                SecondaryButton(title: "Copy path", height: 40) { UIPasteboard.general.string = path }
                            }
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.bottom, 12)
                }
            }
        }
    }

    @ViewBuilder
    private func labelled<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            SectionLabel(title)
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(8)
                .background(Palette.terminalGround)
                .clipShape(RoundedRectangle(cornerRadius: 4))
        }
    }
}
