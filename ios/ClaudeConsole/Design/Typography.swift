import SwiftUI
import UIKit

/// Fraunces for display, JetBrains Mono for anything the machine wrote.
/// Neither font ships in the bundle, so these fall back to the system serif and
/// monospace designs — swap in the real faces by adding them to the target and
/// changing the two `descriptor` calls here.
///
/// Every token scales with the reader's text size. `Font.system(size:)` does not:
/// it is a fixed point size, so the whole app ignored Dynamic Type and the
/// Accessibility sizes did nothing at all. These go through `UIFontMetrics`
/// instead, which keeps the design's size at the default setting and scales from
/// there — with a ceiling, because a chat row that grows without bound stops
/// being a chat row.
enum Typo {
    /// How far a token may grow. Body text earns more room than a chip does.
    private enum Growth {
        static let text: CGFloat = 1.8
        static let compact: CGFloat = 1.4
    }

    private static func scaled(
        _ size: CGFloat,
        weight: Font.Weight,
        design: UIFontDescriptor.SystemDesign,
        growth: CGFloat
    ) -> Font {
        let base = UIFont.systemFont(ofSize: size, weight: uiWeight(weight))
        let styled = base.fontDescriptor.withDesign(design).map { UIFont(descriptor: $0, size: size) } ?? base
        // .body as the metric so all tokens scale by the same ratio and the
        // hierarchy the design sets up survives at every size.
        return Font(UIFontMetrics(forTextStyle: .body)
            .scaledFont(for: styled, maximumPointSize: size * growth))
    }

    private static func uiWeight(_ weight: Font.Weight) -> UIFont.Weight {
        switch weight {
        case .bold: return .bold
        case .semibold: return .semibold
        case .medium: return .medium
        case .light: return .light
        default: return .regular
        }
    }

    static func display(_ size: CGFloat, weight: Font.Weight = .semibold) -> Font {
        scaled(size, weight: weight, design: .serif, growth: Growth.compact)
    }

    static let h1 = display(28)
    static let h2 = display(20)
    static let navTitle = display(22)

    static let body = scaled(17, weight: .regular, design: .default, growth: Growth.text)
    static let bodyEmphasis = scaled(17, weight: .semibold, design: .default, growth: Growth.text)
    static let secondary = scaled(15, weight: .regular, design: .default, growth: Growth.text)
    static let meta = scaled(13, weight: .regular, design: .default, growth: Growth.compact)
    static let chip = scaled(12, weight: .regular, design: .default, growth: Growth.compact)
    /// Text inputs never go below 16pt — anything smaller makes iOS zoom the view.
    static let input = scaled(16, weight: .regular, design: .default, growth: Growth.text)

    /// A size the named tokens do not cover — still scaled, so nothing in the app
    /// is fixed-size text.
    static func text(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        scaled(size, weight: weight, design: .default, growth: size >= 15 ? Growth.text : Growth.compact)
    }

    /// Monospace scales less: it is nearly always a path, a size or a command in a
    /// row that also holds fixed-width chrome.
    static func mono(_ size: CGFloat = 13, weight: Font.Weight = .regular) -> Font {
        scaled(size, weight: weight, design: .monospaced, growth: Growth.compact)
    }
}

/// The uppercase section label the canvas calls `.kk`.
struct SectionLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text.uppercased())
            .font(Typo.chip)
            .tracking(1)
            .foregroundStyle(Palette.muted)
            .accessibilityAddTraits(.isHeader)
    }
}
