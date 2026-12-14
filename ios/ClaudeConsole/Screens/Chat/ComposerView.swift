import SwiftUI
import PhotosUI

/// C5 · the composer. It sits above the keyboard, never behind it; Send becomes
/// Queue while a turn runs; the key hints retire after the first few sends.
struct ComposerView: View {
    @EnvironmentObject var model: ConsoleModel
    @ObservedObject var session: ChatSession
    @State private var draft = ""
    @State private var showAttach = false
    @State private var photo: PhotosPickerItem?
    @State private var uploads: [UploadedFile] = []
    @State private var uploading = false
    @State private var uploadError: String?
    @State private var sendCount = UserDefaults.standard.integer(forKey: "cc.sendCount")
    @FocusState private var focused: Bool

    private var slashPrefix: String? {
        guard draft.hasPrefix("/"), !draft.contains(" ") else { return nil }
        return String(draft.dropFirst()).lowercased()
    }

    private var matches: [SlashCommand] {
        guard let slashPrefix else { return [] }
        return session.commands.filter { $0.name.lowercased().hasPrefix(slashPrefix) }.prefix(6).map { $0 }
    }

    var body: some View {
        VStack(spacing: 0) {
            if !matches.isEmpty { palette }
            if let uploadError {
                Banner(kind: .error, text: "upload failed: \(uploadError)",
                       action: ("Dismiss", { self.uploadError = nil }))
            }
            if !uploads.isEmpty || uploading { attachments }

            if sendCount < 3 && uploads.isEmpty {
                Text("/ for commands · + to attach a photo")
                    .font(Typo.mono(11))
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 4)
            }

            HStack(alignment: .bottom, spacing: 10) {
                Button { showAttach = true } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 18, weight: .medium))
                        .frame(width: 44, height: 44)
                        .background(Palette.secondary)
                        .foregroundStyle(Palette.inkSecondary)
                        .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                }
                .accessibilityLabel("Attach")

                TextField(session.running ? "Queue a message" : "Message", text: $draft, axis: .vertical)
                    .lineLimit(1...6)
                    .font(Typo.input)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 11)
                    .background(Palette.card)
                    .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).stroke(Palette.secondaryBorder, lineWidth: 1))
                    .focused($focused)

                Button(action: submit) {
                    Image(systemName: session.running ? "text.append" : "arrow.up")
                        .font(.system(size: 17, weight: .bold))
                        .frame(width: 44, height: 44)
                        .background(canSend ? Palette.primary : Palette.secondary)
                        .foregroundStyle(canSend ? Palette.onPrimary : Palette.muted)
                        .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                }
                .disabled(!canSend)
                .accessibilityLabel(session.running ? "Queue message" : "Send message")
                .keyboardShortcut(.return, modifiers: .command)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        }
        .background(Palette.ground)
        .overlay(alignment: .top) { Divider().overlay(Palette.border) }
        .confirmationDialog("Attach", isPresented: $showAttach, titleVisibility: .visible) {
            Button("Take a photo") { showCamera = true }
            Button("Photo library") { showPhotoPicker = true }
            Button("Files on this device") { showFileImporter = true }
            Button("Paste from clipboard") { pasteFromClipboard() }
            // The agent works in server paths, and often the file is already there.
            Button("A path on the server") { showServerPath = true }
            Button("Cancel", role: .cancel) {}
        }
        .photosPicker(isPresented: $showPhotoPicker, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in Task { await upload(item) } }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in
                guard let data = image.jpegData(compressionQuality: 0.85) else { return }
                Task { await upload(data: data, name: "photo-\(Int(Date().timeIntervalSince1970)).jpg", mime: "image/jpeg") }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $showFileImporter, allowedContentTypes: [.item]) { result in
            guard case .success(let url) = result else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { return }
            Task { await upload(data: data, name: url.lastPathComponent, mime: "application/octet-stream") }
        }
        .alert("A path on the server", isPresented: $showServerPath) {
            TextField("~/src/console/server/ws.ts", text: $serverPath)
            Button("Add") {
                if !serverPath.isEmpty { draft += (draft.isEmpty ? "" : " ") + serverPath }
                serverPath = ""
            }
            Button("Cancel", role: .cancel) { serverPath = "" }
        } message: {
            Text("The agent reads it from the server's own filesystem — nothing is uploaded.")
        }
    }

    @State private var showPhotoPicker = false
    @State private var showCamera = false
    @State private var showFileImporter = false
    @State private var showServerPath = false
    @State private var serverPath = ""

    private func pasteFromClipboard() {
        if let image = UIPasteboard.general.image, let data = image.jpegData(compressionQuality: 0.85) {
            Task { await upload(data: data, name: "pasted-\(Int(Date().timeIntervalSince1970)).jpg", mime: "image/jpeg") }
        } else if let text = UIPasteboard.general.string {
            draft += (draft.isEmpty ? "" : "\n") + text
        }
    }

    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !uploads.isEmpty
    }

    private var palette: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionLabel("Commands").padding(.horizontal, 16).padding(.top, 8)
            ForEach(matches) { command in
                Button { draft = "/\(command.name) " } label: {
                    HStack(spacing: 10) {
                        Text("/\(command.name)").font(Typo.mono(13, weight: .medium)).foregroundStyle(Palette.ink)
                        Text(command.description).font(Typo.meta).foregroundStyle(Palette.muted).lineLimit(1)
                        Spacer()
                        if let hint = command.argumentHint, !hint.isEmpty {
                            Text(hint).font(Typo.mono(11)).foregroundStyle(Palette.muted)
                        }
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .background(Palette.card)
        .overlay(alignment: .top) { Divider().overlay(Palette.border) }
    }

    private var attachments: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(uploads) { file in
                    Chip(text: "\(file.name) · \(ByteFormat.short(file.size))", onClose: {
                        uploads.removeAll { $0.path == file.path }
                    })
                }
                if uploading {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.mini).tint(Palette.primary)
                        Text("uploading…").font(Typo.meta).foregroundStyle(Palette.muted)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
        }
        .overlay(alignment: .bottom) {
            Text("uploaded to the server — the agent receives paths, not images")
                .font(Typo.mono(10)).foregroundStyle(Palette.muted)
                .padding(.horizontal, 16)
                .offset(y: 10)
        }
        .padding(.bottom, 12)
    }

    private func submit() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSend else { return }
        var message = text.isEmpty ? "See the attached files." : text
        if !uploads.isEmpty {
            message += "\n\nAttached files (read them from these paths):\n" + uploads.map { "- \($0.path)" }.joined(separator: "\n")
        }
        model.send(message, in: session)
        draft = ""
        uploads = []
        sendCount += 1
        UserDefaults.standard.set(sendCount, forKey: "cc.sendCount")
    }

    private func upload(_ item: PhotosPickerItem?) async {
        guard let item, let data = try? await item.loadTransferable(type: Data.self) else { return }
        await upload(data: data, name: "photo-\(Int(Date().timeIntervalSince1970)).jpg", mime: "image/jpeg")
    }

    private func upload(data: Data, name: String, mime: String) async {
        uploading = true
        defer { uploading = false }
        do {
            uploads.append(contentsOf: try await model.api.upload([(name: name, data: data, mime: mime)]))
            uploadError = nil
        } catch {
            uploadError = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }
}
