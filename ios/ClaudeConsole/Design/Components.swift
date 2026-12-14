import SwiftUI

// MARK: - Surfaces

/// The one card shape: card ground, hairline border, 6pt radius.
struct CardSurface<Content: View>: View {
    var padding: CGFloat = 14
    var borderColor: Color = Palette.border
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
            .overlay(
                RoundedRectangle(cornerRadius: Metrics.radius)
                    .stroke(borderColor, lineWidth: 1)
            )
    }
}

// MARK: - Buttons

struct PrimaryButton: View {
    let title: String
    var subtitle: String?
    var height: CGFloat = Metrics.tap
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Typo.text(17, weight: .semibold))
                if let subtitle {
                    Text(subtitle).font(Typo.mono(11)).opacity(0.7)
                }
            }
            .frame(maxWidth: .infinity, minHeight: height)
            .padding(.horizontal, 18)
            .background(Palette.primary)
            .foregroundStyle(Palette.onPrimary)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
        }
        .buttonStyle(.plain)
    }
}

struct SecondaryButton: View {
    let title: String
    var subtitle: String?
    var height: CGFloat = Metrics.tap
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Typo.text(17, weight: .medium))
                if let subtitle {
                    Text(subtitle).font(Typo.mono(11)).foregroundStyle(Palette.muted)
                }
            }
            .frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
            .padding(.horizontal, 18)
            .background(Palette.secondary)
            .foregroundStyle(Palette.inkSecondary)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
            .overlay(
                RoundedRectangle(cornerRadius: Metrics.radius)
                    .stroke(Palette.secondaryBorder, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }
}

struct DestructiveButton: View {
    let title: String
    var height: CGFloat = Metrics.tap
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(Typo.text(17, weight: .medium))
                .frame(maxWidth: .infinity, minHeight: height)
                .background(Palette.secondary)
                .foregroundStyle(Palette.destructive)
                .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                .overlay(
                    RoundedRectangle(cornerRadius: Metrics.radius)
                        .stroke(Palette.destructive, lineWidth: 1)
                )
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Status

/// Status never rides on colour alone (§10): every state carries a glyph too.
enum RunState {
    case running, idle, errored, closed

    var tint: Color {
        switch self {
        case .running: return Palette.highlight
        case .idle: return Palette.primary
        case .errored: return Palette.destructive
        case .closed: return Palette.muted
        }
    }

    var glyph: String {
        switch self {
        case .running: return "circle.dotted"
        case .idle: return "circle.fill"
        case .errored: return "exclamationmark.triangle.fill"
        case .closed: return "circle"
        }
    }

    var label: String {
        switch self {
        case .running: return "running"
        case .idle: return "idle"
        case .errored: return "errored"
        case .closed: return "closed"
        }
    }
}

struct StatusDot: View {
    let state: RunState
    var body: some View {
        Image(systemName: state.glyph)
            .font(.system(size: 9))
            .foregroundStyle(state.tint)
            .accessibilityLabel(state.label)
    }
}

// MARK: - Banners

enum BannerKind {
    case info, warning, error

    var tint: Color {
        switch self {
        case .info: return Palette.muted
        case .warning: return Palette.highlight
        case .error: return Palette.destructive
        }
    }
}

/// Lifecycle events are soft notices, not errors (§8) — only genuine failures are red.
struct Banner: View {
    let kind: BannerKind
    let text: String
    var action: (title: String, run: () -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Rectangle().fill(kind.tint).frame(width: 2)
            Text(text)
                .font(Typo.meta)
                .foregroundStyle(kind == .info ? Palette.muted : kind.tint)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let action {
                Button(action.title, action: action.run)
                    .font(Typo.text(13, weight: .semibold))
                    .foregroundStyle(kind.tint)
            }
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 12)
        .background(kind.tint.opacity(kind == .info ? 0.06 : 0.1))
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Empty & loading

struct EmptyStateView: View {
    let title: String
    let message: String
    var actionTitle: String?
    var action: (() -> Void)?

    var body: some View {
        VStack(spacing: 14) {
            Text(title).font(Typo.h1).foregroundStyle(Palette.ink)
            Text(message)
                .font(Typo.secondary)
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 320)
            if let actionTitle, let action {
                PrimaryButton(title: actionTitle, action: action).frame(maxWidth: 220)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(24)
    }
}

/// Skeleton rows match the real row's two-line rhythm so nothing jumps on arrival.
struct SkeletonBar: View {
    var width: CGFloat?
    var height: CGFloat = 13
    @State private var pulse = false

    var body: some View {
        RoundedRectangle(cornerRadius: 4)
            .fill(Palette.secondary)
            .frame(width: width, height: height)
            .opacity(pulse ? 0.55 : 1)
            .onAppear {
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { pulse = true }
            }
            .accessibilityHidden(true)
    }
}

struct SkeletonRow: View {
    var body: some View {
        CardSurface {
            VStack(alignment: .leading, spacing: 8) {
                SkeletonBar(width: 200)
                SkeletonBar(width: 120, height: 10)
            }
        }
    }
}

// MARK: - Chips

struct Chip: View {
    let text: String
    var mono = true
    var selected = false
    var dirty = false
    var onClose: (() -> Void)?
    var tap: (() -> Void)?

    var body: some View {
        HStack(spacing: 6) {
            Text(text)
                .font(mono ? Typo.mono(12) : Typo.chip)
                .lineLimit(1)
            if dirty {
                Circle().fill(Palette.highlight).frame(width: 6, height: 6)
                    .accessibilityLabel("unsaved")
            }
            if let onClose {
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .frame(width: 30, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close \(text)")
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(selected ? Palette.accent : Palette.secondary)
        .foregroundStyle(selected ? Palette.accentInk : Palette.inkSecondary)
        .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
        .overlay(
            RoundedRectangle(cornerRadius: Metrics.radius)
                .stroke(selected ? Palette.ring : Palette.secondaryBorder, lineWidth: 1)
        )
        .onTapGesture { tap?() }
    }
}

/// A row that reads as tappable, with the press state a finger can actually see.
/// The press highlight, taken from the button itself rather than from a gesture.
///
/// The obvious way to get a pressed state — a `DragGesture(minimumDistance: 0)`
/// attached with `.simultaneousGesture` — claims the touch the instant a finger
/// lands. Inside a List or a ScrollView that beats the scroll pan to it, so a
/// long file list could not be scrolled at all: every drag was read as a press
/// on a row. `ButtonStyle` already reports `isPressed`, and it yields to the
/// scroll view as soon as the finger moves.
private struct PressableRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Palette.accent : Color.clear)
            .contentShape(Rectangle())
    }
}

struct TapRow<Content: View>: View {
    var action: () -> Void
    @ViewBuilder var content: Content

    var body: some View {
        Button(action: action) {
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableRowStyle())
    }
}
