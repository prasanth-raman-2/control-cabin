import SwiftUI

/// G2 · App settings. Keys are masked with the tail visible; Restart is offered
/// only on the failed row — the healthy ones do not invite fiddling.
struct SettingsView: View {
    @EnvironmentObject var model: ConsoleModel
    @StateObject private var notifications = Notifications.shared
    @State private var services: [ServiceInfo] = []
    @State private var envKeys: [EnvKeyInfo] = []
    @State private var changingPassword = false
    @State private var newPassword = ""
    @State private var addingKey = false
    @State private var newKeyName = ""
    @State private var newKeyValue = ""
    @State private var vncOn = false
    @State private var desktopOn = false
    @State private var failure: String?

    var body: some View {
        List {
            if let failure {
                Section {
                    Banner(kind: .error, text: failure, action: ("Dismiss", { self.failure = nil }))
                }
                .listRowBackground(Palette.ground)
            }

            AppearanceSection()

            Section {
                NavigationLink { ConfigCenterView() } label: { Text("Config center") }
                NavigationLink { NotificationSettingsView() } label: {
                    HStack {
                        Text("Notifications")
                        Spacer()
                        Text("\(notifications.enabled.values.filter { $0 }.count) of \(NotificationClass.allCases.count) on")
                            .font(Typo.mono(12)).foregroundStyle(Palette.muted)
                    }
                }
                NavigationLink { BrowserView() } label: { Text("Browser & desktop") }
                Button("Change password") { changingPassword = true }
            }
            .listRowBackground(Palette.card)

            Section {
                ForEach(envKeys) { key in
                    HStack {
                        Text(key.key).font(Typo.mono(13))
                        Spacer()
                        Text(key.masked ?? "••••").font(Typo.mono(12)).foregroundStyle(Palette.muted)
                    }
                    .frame(minHeight: 44)
                    .swipeActions {
                        Button(role: .destructive) {
                            Task {
                                do { try await model.api.deleteEnvKey(key.key) }
                                catch { failure = (error as? APIError)?.errorDescription ?? error.localizedDescription }
                                await load()
                            }
                        } label: { Label("Delete", systemImage: "trash") }
                    }
                }
                if envKeys.isEmpty {
                    Text("No keys set").font(Typo.meta).foregroundStyle(Palette.muted)
                }
                Button("Add a key") { addingKey = true }.foregroundStyle(Palette.accentInk)
            } header: { SectionLabel("Environment keys") } footer: {
                Text("Stored in ~/.config/claude-console/env on the server, never in config.ini.")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
            }
            .listRowBackground(Palette.card)

            Section {
                Toggle(isOn: Binding(get: { vncOn }, set: { on in
                    vncOn = on
                    Task {
                        do { try await model.api.setVNC(on: on, desktop: false) }
                        catch {
                            // a switch that flipped but did nothing is a lie
                            vncOn = !on
                            failure = (error as? APIError)?.errorDescription ?? error.localizedDescription
                        }
                    }
                })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Claude's browser stream")
                        Text("noVNC on the server — what the Browser tab shows.")
                            .font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                }
                .tint(Palette.primary)
                Toggle(isOn: Binding(get: { desktopOn }, set: { on in
                    desktopOn = on
                    Task {
                        do { try await model.api.setVNC(on: on, desktop: true) }
                        catch {
                            desktopOn = !on
                            failure = (error as? APIError)?.errorDescription ?? error.localizedDescription
                        }
                    }
                })) {
                    Text("Full desktop stream")
                }
                .tint(Palette.primary)
            } header: { SectionLabel("Streams") }
            .listRowBackground(Palette.card)

            Section {
                ForEach(services) { service in
                    HStack {
                        StatusDot(state: service.healthy ? .idle : .errored)
                        Text(service.unit).font(Typo.mono(13))
                        Spacer()
                        if service.healthy {
                            Text("up").font(Typo.mono(11)).foregroundStyle(Palette.muted)
                        } else {
                            Button("Restart") { Task { await restart(service.unit) } }
                                .font(Typo.meta)
                                .foregroundStyle(Palette.accentInk)
                        }
                    }
                    .frame(minHeight: 44)
                }
            } header: { SectionLabel("Services") }
            .listRowBackground(Palette.card)

            Section {
                HStack {
                    Text("app \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0")")
                    Spacer()
                    Text(model.status?.claudeVersion ?? "claude-code")
                }
                .font(Typo.mono(11))
                .foregroundStyle(Palette.muted)
                Button("Sign out of this server", role: .destructive) { model.signOut() }
            }
            .listRowBackground(Palette.card)
        }
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle("Settings")
        .task { await load() }
        .alert("Add an environment key", isPresented: $addingKey) {
            TextField("NAME", text: $newKeyName)
            SecureField("value", text: $newKeyValue)
            Button("Add") {
                let name = newKeyName, value = newKeyValue
                newKeyName = ""; newKeyValue = ""
                Task {
                    do { try await model.api.setEnvKey(name, value: value) }
                    catch { failure = (error as? APIError)?.errorDescription ?? error.localizedDescription }
                    await load()
                }
            }
            Button("Cancel", role: .cancel) { newKeyName = ""; newKeyValue = "" }
        } message: {
            Text("The value is written to the server's env file and never shown again — only its tail.")
        }
        .alert("Change password", isPresented: $changingPassword) {
            SecureField("New password", text: $newPassword)
            Button("Change") {
                let value = newPassword
                newPassword = ""
                Task {
                    do { try await model.api.changePassword(value) ; failure = nil }
                    catch { failure = (error as? APIError)?.errorDescription ?? error.localizedDescription }
                }
            }
            Button("Cancel", role: .cancel) { newPassword = "" }
        } message: {
            Text("Every device signed into this server keeps its token; only the password changes.")
        }
    }

    private func restart(_ unit: String) async {
        do {
            try await model.api.restartService(unit)
            failure = nil
        } catch {
            failure = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
        await load()
    }

    private func load() async {
        services = (try? await model.api.services()) ?? []
        envKeys = (try? await model.api.envKeys()) ?? []
        vncOn = (try? await model.api.vncState(desktop: false)) ?? false
        desktopOn = (try? await model.api.vncState(desktop: true)) ?? false
    }
}

/// Mirrors the web console's Appearance card: mode, palette, and whether the
/// terminal keeps its dark colours inside a light theme. Applies instantly —
/// there is nothing here to Save, and it never leaves this device.
private struct AppearanceSection: View {
    private var appearance: AppearanceStore { AppearanceStore.shared }

    var body: some View {
        Section {
            Picker("Theme", selection: Binding(get: { appearance.mode }, set: { appearance.mode = $0 })) {
                ForEach(ThemeMode.allCases) { mode in
                    Label(mode.label, systemImage: mode.symbol).tag(mode)
                }
            }
            .pickerStyle(.segmented)

            ForEach(ThemePaletteID.allCases) { id in paletteRow(id) }

            Toggle(isOn: Binding(get: { appearance.terminalDark }, set: { appearance.terminalDark = $0 })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Keep the terminal dark")
                    Text("The rest of the app follows the theme; the terminal stays on the palette's dark colours.")
                        .font(Typo.meta).foregroundStyle(Palette.muted)
                }
            }
            .tint(Palette.primary)
        } header: { SectionLabel("Appearance") } footer: {
            Text("Saved on this iPhone only.").font(Typo.meta).foregroundStyle(Palette.muted)
        }
        .listRowBackground(Palette.card)
    }

    /// The swatches ARE the real tokens for that palette in the current
    /// resolved mode — computed straight from `ThemeTokens`, never a second,
    /// hand-kept colour table.
    private func paletteRow(_ id: ThemePaletteID) -> some View {
        let tokens = ThemeTokens.resolve(palette: id, dark: appearance.resolvedIsDark, terminalDark: false)
        let selected = appearance.paletteID == id
        return Button {
            appearance.paletteID = id
        } label: {
            HStack(spacing: 12) {
                HStack(spacing: 4) {
                    swatch(tokens.background, border: tokens.border)
                    swatch(tokens.card, border: tokens.border)
                    swatch(tokens.primary, border: nil)
                    swatch(tokens.highlight, border: nil)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(id.name).font(Typo.body).foregroundStyle(Palette.ink)
                    Text(id.blurb).font(Typo.meta).foregroundStyle(Palette.muted)
                }
                Spacer()
                if selected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(Palette.primary)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityLabel(id.name)
    }

    private func swatch(_ color: Color, border: Color?) -> some View {
        RoundedRectangle(cornerRadius: 3)
            .fill(color)
            .frame(width: 14, height: 14)
            .overlay(RoundedRectangle(cornerRadius: 3).stroke(border ?? .clear, lineWidth: border == nil ? 0 : 1))
    }
}

/// N3 · the three classes, grouped by how much they are allowed to interrupt.
struct NotificationSettingsView: View {
    @StateObject private var notifications = Notifications.shared

    var body: some View {
        List {
            ForEach(["Blocking", "Progress", "Ambient"], id: \.self) { group in
                Section {
                    ForEach(NotificationClass.allCases.filter { $0.group == group }) { item in
                        Toggle(isOn: Binding(
                            get: { notifications.enabled[item] ?? false },
                            set: { notifications.enabled[item] = $0 }
                        )) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.title).font(Typo.body)
                                Text(item.blurb).font(Typo.meta).foregroundStyle(Palette.muted)
                            }
                        }
                        .tint(Palette.primary)
                    }
                } header: { SectionLabel(group) }
                .listRowBackground(Palette.card)
            }

            Section {
                // Say plainly whether iOS will actually deliver these — a screen full
                // of switches that iOS is silently ignoring is worse than none.
                HStack {
                    StatusDot(state: notifications.authorized ? .idle : .errored)
                    Text(notifications.authorized ? "iOS is allowing notifications" : "iOS is blocking notifications")
                        .font(Typo.secondary)
                    Spacer()
                    if !notifications.authorized {
                        Button("Open Settings") {
                            if let url = URL(string: UIApplication.openSettingsURLString) {
                                UIApplication.shared.open(url)
                            }
                        }
                        .font(Typo.meta).foregroundStyle(Palette.accentInk)
                    }
                }
                .frame(minHeight: 44)
                if !notifications.authorized {
                    Button("Ask again") { Task { await notifications.requestAuthorization() } }
                        .foregroundStyle(Palette.accentInk)
                }
                // Be exact about the limit rather than implying a push path exists.
                // These are local notifications, posted from the live socket. Remote
                // push would need an Apple Developer Program membership, an APNs key
                // and a sender on the server; this build has none of the three.
                Text("These are posted by the app from its own connection, not pushed by Apple. They arrive while Control Cabin is open or recently backgrounded — once iOS suspends it, nothing is delivered until you open it again, and reopening catches up on what you missed.")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
            }
            .listRowBackground(Palette.card)
        }
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .task { await notifications.refreshAuthorization() }
    }
}
