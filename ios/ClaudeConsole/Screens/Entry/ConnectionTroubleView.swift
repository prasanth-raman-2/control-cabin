import SwiftUI

/// S5 · the full-screen half. The banner half lives in ChatDetailView, because
/// history arrives in a burst on reconnect and the transcript stays readable.
struct ConnectionTroubleView: View {
    @EnvironmentObject var model: ConsoleModel
    let secondsToRetry: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Lost the server").font(Typo.h1)
            Text("Nothing has answered from \(Text(hostLabel).font(Typo.mono(15))) for \(sinceLabel). Your agent is unaffected — chats run server-side and the transcript will replay when the socket comes back.")
                .font(Typo.secondary)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 12) {
                PrimaryButton(title: "Retry now") { model.retryConnection() }
                SecondaryButton(title: "Settings") { model.tab = .settings }
            }
            Text("retrying automatically · next attempt in \(secondsToRetry)s")
                .font(Typo.mono(12))
                .foregroundStyle(Palette.muted)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(Palette.ground)
    }

    private var hostLabel: String { URL(string: model.host)?.host ?? model.host }

    private var sinceLabel: String {
        guard let last = model.lastEventAt else { return "a while" }
        let minutes = Int(Date().timeIntervalSince(last) / 60)
        return minutes < 1 ? "under a minute" : "\(minutes) minute\(minutes == 1 ? "" : "s")"
    }
}
