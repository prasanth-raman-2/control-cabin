import SwiftUI

/// C4 · the blocking prompt. The command is the largest, highest-contrast thing
/// on screen, and "Allow always" names the exact rule it will persist. Buttons
/// are 52pt — above the walking minimum, because this is answered on the move.
struct PermissionCardView: View {
    /// One publisher for every card, made once.
    private static let everySecond = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    let request: PermissionRequest
    var queuePosition: (index: Int, total: Int)?
    var onAllowOnce: () -> Void
    var onAllowAlways: () -> Void
    var onDeny: () -> Void
    var onAllowAll: (() -> Void)?

    @State private var held = 0
    @AccessibilityFocusState private var focused: Bool

    var body: some View {
        CardSurface(borderColor: Palette.highlight.opacity(0.55)) {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    if let queuePosition {
                        SectionLabel("\(queuePosition.index) of \(queuePosition.total)")
                        Spacer()
                        Text("\(queuePosition.total - queuePosition.index) more behind this")
                            .font(Typo.mono(11)).foregroundStyle(Palette.muted)
                    } else {
                        SectionLabel("Permission needed")
                        Spacer()
                        Text("held \(held)s").font(Typo.mono(11)).foregroundStyle(Palette.muted)
                    }
                }

                Text(request.title).font(Typo.bodyEmphasis).foregroundStyle(Palette.ink)

                VStack(alignment: .leading, spacing: 4) {
                    Text(request.command)
                        .font(Typo.mono(14, weight: .medium))
                        .foregroundStyle(Palette.ink)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    if let detail = request.detail {
                        Text(detail).font(Typo.mono(11)).foregroundStyle(Palette.destructive)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.terminalGround)
                .clipShape(RoundedRectangle(cornerRadius: 4))

                // The one-liner is the headline; the arguments are the thing you are
                // actually approving. Hiding them meant approving a file write
                // without being able to see what would be written.
                if let arguments = request.argumentsPreview, !arguments.isEmpty {
                    DisclosureGroup {
                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(arguments)
                                .font(Typo.mono(11.5))
                                .foregroundStyle(Palette.inkSecondary)
                                .textSelection(.enabled)
                        }
                        .frame(maxHeight: 180)
                    } label: {
                        Text("Arguments").font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                    .tint(Palette.accentInk)
                }

                if let cwd = request.cwd {
                    Text("in \(ToolPresentation.shorten(cwd)) · tool \(request.toolName)")
                        .font(Typo.mono(11)).foregroundStyle(Palette.muted)
                } else {
                    Text("tool \(request.toolName)").font(Typo.mono(11)).foregroundStyle(Palette.muted)
                }

                VStack(spacing: 10) {
                    PrimaryButton(title: "Allow once", height: Metrics.tapLarge, action: onAllowOnce)
                        .keyboardShortcut("a", modifiers: [.command, .shift])
                    // Only offered when the server actually supplied a rule —
                    // otherwise the button promised to persist something that
                    // would never be written.
                    if let rule = request.suggestionRule {
                        SecondaryButton(title: "Allow always",
                                        subtitle: "adds rule \(rule)",
                                        height: Metrics.tapLarge,
                                        action: onAllowAlways)
                    }
                    DestructiveButton(title: "Deny", height: Metrics.tapLarge, action: onDeny)
                        .keyboardShortcut("d", modifiers: [.command, .shift])
                }

                // Deliberately a text link, not a button: batch-approving unseen
                // commands should cost a deliberate tap.
                if let onAllowAll, let queuePosition, queuePosition.total > 1 {
                    Button("Allow all \(queuePosition.total) with their suggested rules", action: onAllowAll)
                        .font(Typo.meta)
                        .foregroundStyle(Palette.accentInk)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Permission needed: \(request.title), \(request.command)")
        .accessibilityFocused($focused)
        .accessibilitySortPriority(1)
        .onAppear { focused = true }
        .onAppear { held = Int(Date().timeIntervalSince(request.arrivedAt)) }
        // Hoisted: written inline, a fresh Timer publisher was created and
        // autoconnected on every body evaluation, each one ticking for ever.
        .onReceive(Self.everySecond) { _ in
            held = Int(Date().timeIntervalSince(request.arrivedAt))
        }
    }
}

/// The queued tail: the prompts behind the current one, compact.
struct PermissionQueueRow: View {
    let request: PermissionRequest
    let position: Int
    let total: Int

    var body: some View {
        HStack {
            Text(request.toolName).font(Typo.text(13, weight: .semibold))
            Text(request.command).font(Typo.mono(12)).foregroundStyle(Palette.muted).lineLimit(1)
            Spacer()
            Text("\(position) of \(total)").font(Typo.mono(11)).foregroundStyle(Palette.muted)
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(Palette.card)
        .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).stroke(Palette.border, lineWidth: 1))
    }
}

/// The sticky bar for when the prompt is off-screen (§6).
struct ApprovalsBar: View {
    let count: Int
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Image(systemName: "exclamationmark.circle.fill")
                Text("\(count) approval\(count == 1 ? "" : "s") needed").font(Typo.text(15, weight: .semibold))
                Spacer()
                Text("Go ↓").font(Typo.text(15, weight: .semibold))
            }
            .padding(.horizontal, 16)
            .frame(minHeight: Metrics.tap)
            .background(Palette.highlight)
            .foregroundStyle(Palette.onPrimary)
        }
        .buttonStyle(.plain)
    }
}
