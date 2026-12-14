import SwiftUI
import LocalAuthentication

/// S2 · Unlock. "1 turn running" is the answer to job 1, delivered before the
/// app is even open — so it is fetched from the last replay cursor, not guessed.
struct UnlockView: View {
    @EnvironmentObject var model: ConsoleModel
    @State private var failed: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 26) {
            VStack(alignment: .leading, spacing: 6) {
                Text(hostLabel).font(Typo.h1)
                Text(subtitle).font(Typo.mono(13)).foregroundStyle(Palette.muted)
            }

            Spacer()

            VStack(alignment: .leading, spacing: 18) {
                Image(systemName: "faceid")
                    .font(.system(size: 44))
                    .foregroundStyle(Palette.primary)
                Text("Face ID to unlock. The token stays in the keychain — it is never re-typed.")
                    .font(Typo.secondary)
                    .foregroundStyle(Palette.muted)
                if let failed {
                    Text(failed).font(Typo.meta).foregroundStyle(Palette.destructive)
                }
            }

            Spacer()

            VStack(spacing: 12) {
                SecondaryButton(title: "Use password instead") { model.phase = .connect }
                Button("Wrong server? Change address") {
                    model.signOut()
                }
                .font(Typo.meta)
                .foregroundStyle(Palette.accentInk)
                .frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(Palette.ground)
        .task { await authenticate() }
    }

    private var hostLabel: String {
        URL(string: model.host)?.host ?? model.host
    }

    private var subtitle: String {
        let running = model.runningCount
        let last = model.lastEventAt.map { "last event \(ChatLabel.relative(from: $0))" } ?? "locked"
        return running > 0 ? "\(last) · \(running) turn\(running == 1 ? "" : "s") running" : last
    }

    private func authenticate() async {
        let context = LAContext()
        context.localizedFallbackTitle = "Use password instead"
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            await model.unlock()
            return
        }
        do {
            let ok = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Control Cabin")
            if ok { await model.unlock() }
        } catch {
            failed = "Face ID did not match. Use the password instead."
        }
    }
}
