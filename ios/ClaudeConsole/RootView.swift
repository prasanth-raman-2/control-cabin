import SwiftUI

struct RootView: View {
    @EnvironmentObject var model: ConsoleModel
    /// The OS's actual current scheme. Reading it here — before this view
    /// applies its own `.preferredColorScheme` below — gets the true, live
    /// value regardless of what mode is selected; `.preferredColorScheme` only
    /// affects the environment seen by this view's *children*, not this read.
    @Environment(\.colorScheme) private var systemScheme

    var body: some View {
        Group {
            switch model.phase {
            case .connect:
                ConnectView()
            case .unlock:
                UnlockView()
            case .ready:
                ready
            }
        }
        // `nil` in .system mode: don't override, so both this and every
        // descendant's @Environment(\.colorScheme) follow the OS, and native
        // controls (keyboards, alerts, share sheets) match it too.
        .preferredColorScheme(preferredScheme)
        .tint(Palette.primary)
        .onChange(of: systemScheme) { _, scheme in AppearanceStore.shared.systemIsDark = scheme == .dark }
        .task { AppearanceStore.shared.systemIsDark = systemScheme == .dark }
    }

    private var preferredScheme: ColorScheme? {
        switch AppearanceStore.shared.mode {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    @ViewBuilder
    private var ready: some View {
        if case .waiting(let seconds) = model.connectionState, model.lastEventAt == nil {
            // Never connected on this launch — the full-screen S5, not a banner.
            ConnectionTroubleView(secondsToRetry: seconds)
        } else {
            AdaptiveRoot()
        }
    }
}
