import SwiftUI

// MARK: - Appearance: mode + palette, device-local (mirrors web's lib/appearance.ts)

/// System follows `UITraitCollection`; the other two pin it. Mirrors the web
/// console's `ThemeMode` exactly, so the same mental model applies to both.
enum ThemeMode: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var label: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }
    var symbol: String {
        switch self {
        case .system: return "circle.lefthalf.filled"
        case .light: return "sun.max"
        case .dark: return "moon"
        }
    }
}

/// Three looks, each designed for both modes — same set as the web console, so
/// switching devices never means relearning the palette.
enum ThemePaletteID: String, CaseIterable, Identifiable {
    case paper, graphite, harbor
    var id: String { rawValue }
    var name: String {
        switch self {
        case .paper: return "Paper & ink"
        case .graphite: return "Graphite"
        case .harbor: return "Harbor"
        }
    }
    var blurb: String {
        switch self {
        case .paper: return "Green-black and cream. The console's own look."
        case .graphite: return "Neutral slate with a steel-blue accent."
        case .harbor: return "Deep navy, marine blue, a coral highlight."
        }
    }
}

/// One full set of roles for one (palette, mode) pair — the same roles as the
/// web's CSS custom properties, converted from the identical HSL values to exact
/// hex equivalents so the two clients render pixel-for-pixel the same colours.
struct ThemeTokens {
    let background: Color
    let foreground: Color
    let card: Color
    let cardForeground: Color
    let primary: Color
    let primaryForeground: Color
    let secondary: Color
    let secondaryForeground: Color
    let muted: Color
    let mutedForeground: Color
    let accent: Color
    let accentForeground: Color
    let highlight: Color
    let destructive: Color
    let destructiveForeground: Color
    let border: Color
    let input: Color
    let ring: Color
    /// SwiftTerm wants concrete colours at view-creation time, same as xterm
    /// wanting hex strings on the web — neither can resolve a live token.
    let terminalGround: Color
    let terminalInk: Color
    let terminalCursor: Color

    /// The chrome half, by (palette, dark). Values transcribed from
    /// `web/src/index.css`'s six token blocks — see that file for the source of
    /// truth and the contrast notes (two `highlight` values were darkened there
    /// to clear 4.5:1 against `secondary`; carried through here unchanged).
    private static func chrome(_ palette: ThemePaletteID, dark: Bool) -> ThemeTokens {
        switch (palette, dark) {
        case (.paper, true):
            return ThemeTokens(
                background: 0x121715, foreground: 0xEAE5DC, card: 0x191F1D, cardForeground: 0xEAE5DC,
                primary: 0x85B79E, primaryForeground: 0x121715, secondary: 0x262C2A, secondaryForeground: 0xDAD4C8,
                muted: 0x262C2A, mutedForeground: 0xA39C8F, accent: 0x29322F, accentForeground: 0x9FC6B2,
                highlight: 0xCEAE64, destructive: 0xCB5E4D, destructiveForeground: 0x121715,
                border: 0x2F3734, input: 0x38423F, ring: 0x6EAA8C,
                terminal: (0x121714, 0xE6DDD0, 0x8FBFA8)
            )
        case (.paper, false):
            return ThemeTokens(
                background: 0xF8F6F2, foreground: 0x1A2320, card: 0xFDFDFC, cardForeground: 0x1A2320,
                primary: 0x3D7158, primaryForeground: 0xFAF8F5, secondary: 0xECE9E4, secondaryForeground: 0x323E3A,
                muted: 0xECE9E4, mutedForeground: 0x5E6E68, accent: 0xDEE8E3, accentForeground: 0x2D5844,
                highlight: 0x8C6117, destructive: 0xB63D2B, destructiveForeground: 0xFBFAF8,
                border: 0xDEDBD3, input: 0xD3CEC5, ring: 0x478568,
                terminal: (0xF7F4EE, 0x1C2320, 0x3F7A62)
            )
        case (.graphite, true):
            return ThemeTokens(
                background: 0x14161A, foreground: 0xE2E4E9, card: 0x1B1D22, cardForeground: 0xE2E4E9,
                primary: 0x7D9FCA, primaryForeground: 0x14161A, secondary: 0x272A2F, secondaryForeground: 0xD1D5DB,
                muted: 0x272A2F, mutedForeground: 0x969CA6, accent: 0x2C2F35, accentForeground: 0x9EBADB,
                highlight: 0xD6B166, destructive: 0xD25E56, destructiveForeground: 0x14161A,
                border: 0x31343A, input: 0x3A3D45, ring: 0x678FC1,
                terminal: (0x13161B, 0xE3E7EE, 0x7FA9DD)
            )
        case (.graphite, false):
            return ThemeTokens(
                background: 0xF6F7F8, foreground: 0x181C25, card: 0xFFFFFF, cardForeground: 0x181C25,
                primary: 0x315B9B, primaryForeground: 0xF9FAFB, secondary: 0xE8EAED, secondaryForeground: 0x333947,
                muted: 0xE8EAED, mutedForeground: 0x616875, accent: 0xE1E7EF, accentForeground: 0x234476,
                highlight: 0x8E5E15, destructive: 0xC0342A, destructiveForeground: 0xFFFFFF,
                border: 0xD7DAE0, input: 0xC9CDD4, ring: 0x3869B2,
                terminal: (0xF6F7F9, 0x1A2030, 0x2F5FA6)
            )
        case (.harbor, true):
            return ThemeTokens(
                background: 0x11171D, foreground: 0xE3E8EE, card: 0x171E27, cardForeground: 0xE3E8EE,
                primary: 0x64B1D8, primaryForeground: 0x11171D, secondary: 0x232B34, secondaryForeground: 0xCED6DE,
                muted: 0x232B34, mutedForeground: 0x929EAA, accent: 0x25313C, accentForeground: 0x94CAE6,
                highlight: 0xE88F54, destructive: 0xD46054, destructiveForeground: 0x11171D,
                border: 0x2B3540, input: 0x333F4C, ring: 0x4BA5D2,
                terminal: (0x0F161F, 0xE4EAF1, 0x6CB8E6)
            )
        case (.harbor, false):
            return ThemeTokens(
                background: 0xF4F8FA, foreground: 0x151D28, card: 0xFFFFFF, cardForeground: 0x151D28,
                primary: 0x1D6AA5, primaryForeground: 0xF8FAFC, secondary: 0xE4EBF1, secondaryForeground: 0x303B4B,
                muted: 0xE4EBF1, mutedForeground: 0x5E6A78, accent: 0xDFE9F1, accentForeground: 0x155484,
                highlight: 0xA54812, destructive: 0xC33728, destructiveForeground: 0xFFFFFF,
                border: 0xD3DCE4, input: 0xC3CFDA, ring: 0x227BBF,
                terminal: (0xF4F8FC, 0x131C28, 0x1F6FB0)
            )
        }
    }

    private init(
        background: UInt32, foreground: UInt32, card: UInt32, cardForeground: UInt32,
        primary: UInt32, primaryForeground: UInt32, secondary: UInt32, secondaryForeground: UInt32,
        muted: UInt32, mutedForeground: UInt32, accent: UInt32, accentForeground: UInt32,
        highlight: UInt32, destructive: UInt32, destructiveForeground: UInt32,
        border: UInt32, input: UInt32, ring: UInt32,
        terminal: (UInt32, UInt32, UInt32)
    ) {
        self.background = Color(hex: background)
        self.foreground = Color(hex: foreground)
        self.card = Color(hex: card)
        self.cardForeground = Color(hex: cardForeground)
        self.primary = Color(hex: primary)
        self.primaryForeground = Color(hex: primaryForeground)
        self.secondary = Color(hex: secondary)
        self.secondaryForeground = Color(hex: secondaryForeground)
        self.muted = Color(hex: muted)
        self.mutedForeground = Color(hex: mutedForeground)
        self.accent = Color(hex: accent)
        self.accentForeground = Color(hex: accentForeground)
        self.highlight = Color(hex: highlight)
        self.destructive = Color(hex: destructive)
        self.destructiveForeground = Color(hex: destructiveForeground)
        self.border = Color(hex: border)
        self.input = Color(hex: input)
        self.ring = Color(hex: ring)
        self.terminalGround = Color(hex: terminal.0)
        self.terminalInk = Color(hex: terminal.1)
        self.terminalCursor = Color(hex: terminal.2)
    }

    /// `terminalDark` mirrors the web's "Keep the terminal dark" switch: on a
    /// light chrome, the terminal alone keeps this palette's dark colours.
    static func resolve(palette: ThemePaletteID, dark: Bool, terminalDark: Bool) -> ThemeTokens {
        let c = chrome(palette, dark: dark)
        guard !dark, terminalDark else { return c }
        let darkTerm = chrome(palette, dark: true)
        return ThemeTokens(
            background: c, terminalGround: darkTerm.terminalGround,
            terminalInk: darkTerm.terminalInk, terminalCursor: darkTerm.terminalCursor
        )
    }

    /// Copies every chrome role from `background` and swaps in a different
    /// terminal triple — used only by `resolve` for the "keep dark" override.
    private init(background other: ThemeTokens, terminalGround: Color, terminalInk: Color, terminalCursor: Color) {
        self.background = other.background
        self.foreground = other.foreground
        self.card = other.card
        self.cardForeground = other.cardForeground
        self.primary = other.primary
        self.primaryForeground = other.primaryForeground
        self.secondary = other.secondary
        self.secondaryForeground = other.secondaryForeground
        self.muted = other.muted
        self.mutedForeground = other.mutedForeground
        self.accent = other.accent
        self.accentForeground = other.accentForeground
        self.highlight = other.highlight
        self.destructive = other.destructive
        self.destructiveForeground = other.destructiveForeground
        self.border = other.border
        self.input = other.input
        self.ring = other.ring
        self.terminalGround = terminalGround
        self.terminalInk = terminalInk
        self.terminalCursor = terminalCursor
    }
}

/// Mode + palette + "keep the terminal dark", persisted to `UserDefaults` only —
/// a device preference, never sent to the server, exactly like the web console's
/// `localStorage['cc.appearance']`.
///
/// `@Observable`, not `ObservableObject`: every read of `Palette.xxx` below goes
/// through `AppearanceStore.shared` directly, with no `@Environment` or
/// `@ObservedObject` wrapper at 350-odd call sites across the app. That only
/// re-renders on change because Swift's Observation framework tracks property
/// access wherever it happens — inside any SwiftUI `body`, not just through a
/// property-wrapper-held reference — which is exactly the property this class
/// needs and `ObservableObject`/`@Published` (used everywhere else in this app)
/// does not have.
@Observable
final class AppearanceStore {
    static let shared = AppearanceStore()

    private enum Keys {
        static let mode = "cc.appearance.mode"
        static let palette = "cc.appearance.palette"
        static let terminalDark = "cc.appearance.terminalDark"
    }

    var mode: ThemeMode { didSet { UserDefaults.standard.set(mode.rawValue, forKey: Keys.mode) } }
    var paletteID: ThemePaletteID { didSet { UserDefaults.standard.set(paletteID.rawValue, forKey: Keys.palette) } }
    var terminalDark: Bool { didSet { UserDefaults.standard.set(terminalDark, forKey: Keys.terminalDark) } }

    /// Kept live afterward by `@Environment(\.colorScheme)` at the root (see
    /// `RootView`) — a plain singleton has no environment of its own to read
    /// `UITraitCollection` changes from. Seeded correctly here at construction
    /// time, though: `RootView`'s `.task` is the first LIVE update, but it runs
    /// only after the first render, so a hardcoded `true` here (there was one)
    /// meant a `.system`-mode launch on a phone actually in Light mode drew one
    /// full frame of dark colours before correcting itself — the same
    /// no-flash bar the web console's pre-paint script exists to clear.
    var systemIsDark = UITraitCollection.current.userInterfaceStyle == .dark

    private init() {
        let d = UserDefaults.standard
        mode = ThemeMode(rawValue: d.string(forKey: Keys.mode) ?? "") ?? .dark
        paletteID = ThemePaletteID(rawValue: d.string(forKey: Keys.palette) ?? "") ?? .paper
        terminalDark = d.bool(forKey: Keys.terminalDark)
    }

    var resolvedIsDark: Bool {
        switch mode {
        case .system: return systemIsDark
        case .light: return false
        case .dark: return true
        }
    }

    var tokens: ThemeTokens { .resolve(palette: paletteID, dark: resolvedIsDark, terminalDark: terminalDark) }
}

/// The console's palette. Values are computed, not stored: every case here
/// forwards to `AppearanceStore.shared.tokens`, so every existing call site
/// (`Palette.ground`, `Palette.card`, …) keeps compiling unchanged and now also
/// recolours live when the theme changes — no per-file migration needed.
enum Palette {
    static var ground: Color { AppearanceStore.shared.tokens.background }
    static var card: Color { AppearanceStore.shared.tokens.card }
    static var ink: Color { AppearanceStore.shared.tokens.foreground }
    static var inkSecondary: Color { AppearanceStore.shared.tokens.secondaryForeground }
    static var muted: Color { AppearanceStore.shared.tokens.mutedForeground }
    static var secondary: Color { AppearanceStore.shared.tokens.secondary }
    static var secondaryBorder: Color { AppearanceStore.shared.tokens.border }
    static var accent: Color { AppearanceStore.shared.tokens.accent }
    static var accentInk: Color { AppearanceStore.shared.tokens.accentForeground }
    static var primary: Color { AppearanceStore.shared.tokens.primary }
    static var onPrimary: Color { AppearanceStore.shared.tokens.primaryForeground }
    static var highlight: Color { AppearanceStore.shared.tokens.highlight }
    static var destructive: Color { AppearanceStore.shared.tokens.destructive }
    static var border: Color { AppearanceStore.shared.tokens.border }
    static var ring: Color { AppearanceStore.shared.tokens.ring }

    /// The terminal is its own surface — see the design's Foundations board.
    static var terminalGround: Color { AppearanceStore.shared.tokens.terminalGround }
    static var terminalInk: Color { AppearanceStore.shared.tokens.terminalInk }
    static var terminalCursor: Color { AppearanceStore.shared.tokens.terminalCursor }
}

extension Color {
    /// `#rrggbb`, for the two places that cannot take a `Color`: SwiftTerm and
    /// the mermaid web view. Exactly why `terminalTheme()` exists on the web —
    /// neither xterm nor a `WKWebView` can resolve one of our tokens.
    var hexString: String {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard UIColor(self).getRed(&r, green: &g, blue: &b, alpha: &a) else { return "#000000" }
        let byte = { (v: CGFloat) in Int((min(1, max(0, v)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(r), byte(g), byte(b))
    }

    init(hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: 1
        )
    }
}

enum Motion {
    static let fast: Double = 0.15
    static let base: Double = 0.22
    static let slow: Double = 0.32
    /// The design's easing: cubic-bezier(.2, 0, 0, 1).
    static let ease = Animation.timingCurve(0.2, 0, 0, 1, duration: base)
    static let easeFast = Animation.timingCurve(0.2, 0, 0, 1, duration: fast)
}

enum Metrics {
    static let radius: CGFloat = 6
    static let sheetRadius: CGFloat = 16
    /// Every control the design calls tappable is at least this tall.
    static let tap: CGFloat = 48
    /// Permission buttons are deliberately larger — answered while walking.
    static let tapLarge: CGFloat = 52
    static let gutter: CGFloat = 16
}
