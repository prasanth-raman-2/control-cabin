import SwiftUI

/// S4 · New session. Every picker is pre-filled from the server's own defaults,
/// so the sheet's job is only to override them for this one chat.
struct NewSessionSheet: View {
    @EnvironmentObject var model: ConsoleModel
    @Environment(\.dismiss) private var dismiss
    @State private var directory = ""
    @State private var browsing = false
    @State private var chatModel = ""
    @State private var permissionMode = "default"
    @State private var effort = ""

    private let models = ModelLabel.choices
    private let modes = PermissionModeLabel.all
    private let efforts = ["low", "medium", "high", "xhigh", "max"]

    private var recents: [String] {
        model.projects.compactMap(\.path).prefix(3).map { $0 }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionLabel("Working directory")
                        Button { browsing = true } label: {
                            HStack {
                                Text(ToolPresentation.shorten(directory.isEmpty ? (model.status?.home ?? "~") : directory))
                                    .font(Typo.mono(14)).lineLimit(1)
                                Spacer()
                                Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Palette.muted)
                            }
                            .frame(minHeight: Metrics.tap)
                            .padding(.horizontal, 14)
                            .background(Palette.card)
                            .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).stroke(Palette.border, lineWidth: 1))
                        }
                        .buttonStyle(.plain)

                        // Root shortcuts reflect the server's jail roots.
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(model.fileRoots, id: \.self) { root in
                                    Chip(text: root == model.status?.home ? "~" : root,
                                         selected: directory == root,
                                         tap: { directory = root })
                                }
                            }
                        }
                        if !recents.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Recent").font(Typo.meta).foregroundStyle(Palette.muted)
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 8) {
                                        ForEach(recents, id: \.self) { recent in
                                            Chip(text: ToolPresentation.shorten(recent),
                                                 selected: directory == recent,
                                                 tap: { directory = recent })
                                        }
                                    }
                                }
                            }
                        }
                    }

                    VStack(spacing: 0) {
                        picker(title: "Model", selection: $chatModel, options: models, emptyLabel: "from settings.json")
                        Divider().overlay(Palette.border)
                        picker(title: "Permission mode", selection: $permissionMode, options: modes, emptyLabel: nil)
                        Divider().overlay(Palette.border)
                        picker(title: "Reasoning effort", selection: $effort, options: efforts, emptyLabel: "from settings.json")
                    }
                    .background(Palette.card)
                    .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).stroke(Palette.border, lineWidth: 1))

                    if permissionMode == "bypassPermissions" {
                        CardSurface(borderColor: Palette.destructive.opacity(0.6)) {
                            Text("**bypassPermissions is on.** This chat will run tools — including writes and shell commands — without asking you first. It is the server default; change it here if you want prompts.")
                                .font(Typo.meta)
                                .foregroundStyle(Palette.destructive)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }

                    PrimaryButton(title: "Start chat") {
                        let cwd = directory.isEmpty ? (model.status?.home ?? "") : directory
                        guard !cwd.isEmpty else { return }
                        model.newChat(cwd: cwd, model: chatModel, permissionMode: permissionMode, effort: effort)
                        dismiss()
                    }
                }
                .padding(20)
            }
            .background(Palette.ground)
            .navigationTitle("New chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .navigationDestination(isPresented: $browsing) {
                DirectoryBrowser(selection: $directory)
            }
        }
        .onAppear {
            if directory.isEmpty { directory = model.status?.home ?? "" }
            chatModel = model.chatDefaults.model
            permissionMode = model.chatDefaults.permissionMode.isEmpty ? "default" : model.chatDefaults.permissionMode
            effort = model.chatDefaults.effort
        }
    }

    @ViewBuilder
    private func picker(title: String, selection: Binding<String>, options: [String], emptyLabel: String?) -> some View {
        HStack {
            Text(title).font(Typo.body)
            Spacer()
            Menu {
                if let emptyLabel {
                    Button(emptyLabel) { selection.wrappedValue = "" }
                }
                ForEach(options, id: \.self) { option in
                    Button(options == PermissionModeLabel.all ? PermissionModeLabel.pretty(option) : (title == "Model" ? ModelLabel.pretty(option) : option)) {
                        selection.wrappedValue = option
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Text(selection.wrappedValue.isEmpty ? (emptyLabel ?? "default") : (title == "Model" ? ModelLabel.pretty(selection.wrappedValue) : PermissionModeLabel.pretty(selection.wrappedValue)))
                        .font(Typo.mono(13))
                        .foregroundStyle(selection.wrappedValue == "bypassPermissions" ? Palette.destructive : Palette.accentInk)
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 10)).foregroundStyle(Palette.muted)
                }
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: Metrics.tap)
    }
}

/// The directory browser, jailed to the server's roots. A refusal is a legible
/// sentence naming both the path and the roots — never a spinner.
struct DirectoryBrowser: View {
    @EnvironmentObject var model: ConsoleModel
    @Environment(\.dismiss) private var dismiss
    @Binding var selection: String
    @State private var listing: DirListing?
    @State private var entries: [DirEntry] = []
    @State private var refusal: String?
    @State private var loading = true

    var body: some View {
        VStack(spacing: 0) {
            if let listing {
                HStack {
                    Text(ToolPresentation.shorten(listing.path))
                        .font(Typo.mono(12)).foregroundStyle(Palette.muted).lineLimit(1)
                    Spacer()
                    if !entries.isEmpty {
                        Text("\(entries.count) items").font(Typo.mono(11)).foregroundStyle(Palette.muted)
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 8)
            }

            if let refusal {
                CardSurface(borderColor: Palette.destructive) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Outside the allowed roots").font(Typo.bodyEmphasis).foregroundStyle(Palette.destructive)
                        Text(refusal).font(Typo.meta).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.horizontal, 16)
            }

            List {
                if let parent = listing?.parent {
                    TapRow(action: { load(path: parent) }) {
                        Label("..", systemImage: "arrow.turn.left.up").font(Typo.mono(14))
                    }
                    .listRowBackground(Palette.ground)
                }
                ForEach(listing?.dirs ?? [], id: \.self) { dir in
                    TapRow(action: { load(path: (listing!.path as NSString).appendingPathComponent(dir)) }) {
                        HStack {
                            Image(systemName: "folder.fill").foregroundStyle(Palette.accentInk.opacity(0.7))
                            Text(dir).font(Typo.mono(14))
                            Spacer()
                            Image(systemName: "chevron.right").font(.system(size: 11)).foregroundStyle(Palette.muted)
                        }
                    }
                    .listRowBackground(Palette.ground)
                }
                // Files are shown dimmed and unselectable — you can confirm you are
                // in the right place without being able to pick one.
                ForEach(entries.filter { !$0.dir }) { entry in
                    HStack {
                        Text(entry.name).font(Typo.mono(13))
                        Spacer()
                        Text(ByteFormat.short(entry.size)).font(Typo.mono(11))
                    }
                    .foregroundStyle(Palette.muted.opacity(0.7))
                    .frame(minHeight: 40)
                    .listRowBackground(Palette.ground)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .overlay { if loading { ProgressView().tint(Palette.primary) } }

            PrimaryButton(title: "Use \(ToolPresentation.shorten(listing?.path ?? ""))") {
                selection = listing?.path ?? selection
                dismiss()
            }
            .padding(16)
        }
        .background(Palette.ground)
        .navigationTitle("Choose directory")
        .navigationBarTitleDisplayMode(.inline)
        .task { load(path: selection.isEmpty ? nil : selection) }
    }

    private func load(path: String?) {
        loading = true
        refusal = nil
        Task {
            do {
                let listing = try await model.api.dirs(path: path)
                self.listing = listing
                // the entries call gives sizes for the dimmed file rows
                if let payload = try? await model.api.file(path: listing.path), payload.kind == "dir" {
                    entries = payload.entries ?? []
                }
            } catch {
                // Only a refusal is a refusal — a dropped connection or a 500 is not,
                // and claiming the path is out of bounds sends the user looking for
                // a setting that would not have helped.
                if case APIError.http(let code, let message) = error, code == 400 || code == 403 {
                    let roots = model.fileRoots.map(ToolPresentation.shorten).joined(separator: " or ")
                    refusal = message.localizedCaseInsensitiveContains("outside")
                        ? "\(ToolPresentation.shorten(path ?? "")) is not under \(roots), so the server refused it. The roots come from `[paths] extra_file_roots` in the server's config.ini."
                        : message
                } else {
                    refusal = (error as? APIError)?.errorDescription ?? error.localizedDescription
                }
            }
            loading = false
        }
    }
}
