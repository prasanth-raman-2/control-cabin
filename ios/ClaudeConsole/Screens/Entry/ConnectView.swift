import SwiftUI

/// S1 · Server connect. Two failures that read differently: a refused password
/// (the server is fine) and an unreachable host (the password never left the phone).
struct ConnectView: View {
    @EnvironmentObject var model: ConsoleModel
    @State private var address = UserDefaults.standard.string(forKey: "cc.host")
        ?? ConsoleDefaults.defaultServerAddress
    @State private var password = ""
    @State private var revealPassword = false
    @FocusState private var focus: Field?

    private enum Field { case address, password }

    private var unreachable: Bool {
        (model.connectError ?? "").localizedCaseInsensitiveContains("nothing answered")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Control Cabin").font(Typo.h1)
                    Text("One server, one password. Point this at your machine.")
                        .font(Typo.secondary).foregroundStyle(Palette.muted)
                }
                .padding(.top, 40)

                VStack(alignment: .leading, spacing: 18) {
                    field(title: "Server address") {
                        TextField("https://box.local:8443", text: $address)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .font(Typo.mono(15))
                            .foregroundStyle(Palette.ink)
                            .tint(Palette.primary)
                            .focused($focus, equals: .address)
                    }

                    reachabilityLine

                    if unreachable {
                        CardSurface(borderColor: Palette.destructive) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Can't reach that host")
                                    .font(Typo.bodyEmphasis).foregroundStyle(Palette.destructive)
                                Text("Nothing answered there. **The password was never sent.** Check the server is up, and that you're on the same network or VPN.")
                                    .font(Typo.meta).foregroundStyle(Palette.muted)
                            }
                        }
                    }

                    field(title: "Password") {
                        HStack {
                            Group {
                                if revealPassword {
                                    TextField("password", text: $password)
                                } else {
                                    SecureField("••••••••", text: $password)
                                }
                            }
                            .font(Typo.mono(15))
                            .foregroundStyle(Palette.ink)
                            .tint(Palette.primary)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .password)

                            Button(revealPassword ? "Hide" : "Show") { revealPassword.toggle() }
                                .font(Typo.meta)
                                .foregroundStyle(Palette.accentInk)
                        }
                    }

                    if let error = model.connectError, !unreachable {
                        Text(error)
                            .font(Typo.meta)
                            .foregroundStyle(Palette.destructive)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    PrimaryButton(title: unreachable ? "Retry" : "Connect") { attempt() }
                        .opacity(model.connecting ? 0.6 : 1)
                        .disabled(model.connecting || address.isEmpty || password.isEmpty)

                    Text("Private network or Tailscale only. A self-signed certificate is trusted once, per device. The password then lives in the keychain and Face ID unlocks it.")
                        .font(Typo.meta)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(24)
        }
        .background(Palette.ground)
        .onSubmit(attempt)
        .task { if !address.isEmpty { await model.probe(address: address) } }
        .onChange(of: focus) { previous, _ in
            // leaving the address field re-checks the host, so the answer is fresh
            // by the time the password is typed
            if previous == .address, !address.isEmpty {
                Task { await model.probe(address: address) }
            }
        }
    }

    /// The line the design puts directly under the address, so the user always
    /// knows which half of "address + password" is the one that failed.
    @ViewBuilder
    private var reachabilityLine: some View {
        switch model.reachability {
        case .unknown:
            EmptyView()
        case .checking:
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini).tint(Palette.muted)
                Text("checking the host…").font(Typo.meta).foregroundStyle(Palette.muted)
            }
        case .ok(let ms, let secure):
            HStack(spacing: 6) {
                StatusDot(state: .idle)
                Text("Host answered in \(ms)ms").font(Typo.meta).foregroundStyle(Palette.muted)
                if !secure {
                    Text("· not encrypted").font(Typo.meta).foregroundStyle(Palette.highlight)
                }
            }
        case .failed(let message):
            HStack(spacing: 6) {
                StatusDot(state: .errored)
                Text(message).font(Typo.meta).foregroundStyle(Palette.destructive).lineLimit(2)
            }
        }
    }

    @ViewBuilder
    private func field<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(Typo.meta).foregroundStyle(Palette.muted)
            content()
                .padding(.horizontal, 12)
                .frame(minHeight: Metrics.tap)
                .background(Palette.card)
                .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                .overlay(
                    RoundedRectangle(cornerRadius: Metrics.radius)
                        .stroke(Palette.secondaryBorder, lineWidth: 1)
                )
        }
    }

    private func attempt() {
        Task { await model.connect(address: address, password: password) }
    }
}
