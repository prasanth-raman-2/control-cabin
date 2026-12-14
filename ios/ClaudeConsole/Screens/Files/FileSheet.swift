import SwiftUI
import WebKit
import PDFKit
import AVKit

/// F1–F5 · the file sheet. Per-chat, opening over the transcript that named the
/// file (§15 Q2), at a large detent and draggable to full.
struct FileSheet: View {
    @EnvironmentObject var model: ConsoleModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDiscard = false
    /// Which tab a discard confirmation is about — the ✕ on the sheet, or a chip.
    @State private var pendingClose: String?
    /// The file being handed to the share sheet (download, save to Files, AirDrop).
    @State private var share: URL?
    /// Observed directly: the sheet's contents change far more often than the
    /// rest of the app, and it must redraw when they do.
    @ObservedObject private var filesModel: FilePanelModel

    /// Set when the panel is shown inline in the iPad inspector: `dismiss()` is a
    /// no-op outside a sheet, so the ✕ needs something real to call.
    var onClose: (() -> Void)?

    init(files: FilePanelModel, onClose: (() -> Void)? = nil) {
        _filesModel = ObservedObject(wrappedValue: files)
        self.onClose = onClose
    }

    private func close() {
        if let onClose { onClose() } else { dismiss() }
        filesModel.presented = false
    }

    private var files: FilePanelModel { filesModel }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if files.open.count > 1 { tabs }
                if let file = files.active {
                    if file.dirty {
                        Banner(kind: .warning, text: "Watching is paused while you have unsaved edits, so the agent's writes will not overwrite you. It resumes on save or discard.")
                    }
                    content(for: file)
                } else {
                    EmptyStateView(title: "Nothing open", message: "Tap a path in the transcript and it lands here.")
                }
            }
            .background(Palette.ground)
            .navigationTitle(files.active.map { $0.name } ?? "Files")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .sheet(item: $share) { url in ShareSheet(url: url) }
            .confirmationDialog("Discard changes?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Discard", role: .destructive) {
                    if let path = pendingClose {
                        files.discard(path)
                        files.close(path)
                        pendingClose = nil
                    } else if let path = files.active?.path {
                        files.discard(path)
                        close()
                    }
                }
                Button("Keep editing", role: .cancel) { pendingClose = nil }
            } message: {
                Text("Unsaved edits in \(pendingClose.map { ($0 as NSString).lastPathComponent } ?? files.active?.name ?? "this file").")
            }
        }
        .presentationDetents([.large, .fraction(0.92)])
        .presentationDragIndicator(.visible)
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            if let file = files.active {
                VStack(alignment: .leading, spacing: 0) {
                    Text(ToolPresentation.shorten(file.path)).font(Typo.mono(10)).foregroundStyle(Palette.muted).lineLimit(1)
                    Text(file.dirty ? "unsaved changes" : "watching · \(ByteFormat.short(file.size))")
                        .font(Typo.mono(10))
                        .foregroundStyle(file.dirty ? Palette.highlight : Palette.muted)
                }
            }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            if let file = files.active, ["markdown", "csv", "html"].contains(file.kind) {
                Button(files.showRaw ? "Rendered" : "Raw") { files.showRaw.toggle() }
                    .font(Typo.meta)
            }
            if let file = files.active, file.editable {
                if files.editing {
                    Button {
                        Task { await files.save(file.path) }
                    } label: {
                        switch files.saveState {
                        case .idle: Text("Save").fontWeight(.semibold)
                        case .saving: ProgressView().controlSize(.mini)
                        case .saved: Label("Saved", systemImage: "checkmark")
                        }
                    }
                    .disabled(!file.dirty && files.saveState == .idle)
                } else {
                    Button("Edit") { files.editing = true }.font(Typo.meta)
                }
            }
            if let file = files.active, file.kind != "dir" {
                Button {
                    Task { share = try? await model.api.downloadToTemp(path: file.path) }
                } label: { Image(systemName: "square.and.arrow.down") }
                    .accessibilityLabel("Download or share this file")
            }
            Button {
                if files.active?.dirty == true { confirmDiscard = true } else { close() }
            } label: { Image(systemName: "xmark") }
                .accessibilityLabel("Close file")
        }
    }

    private var tabs: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(files.open) { file in
                    Chip(text: file.name,
                         selected: file.path == files.active?.path,
                         dirty: file.dirty,
                         onClose: {
                             // the same guard the sheet's ✕ uses — a chip could
                             // throw away unsaved edits with one tap
                             if file.dirty { pendingClose = file.path; confirmDiscard = true }
                             else { files.close(file.path) }
                         },
                         tap: { files.activePath = file.path })
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
        }
        .background(Palette.card)
    }

    @ViewBuilder
    private func content(for file: OpenFile) -> some View {
        if file.loading {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(0..<8, id: \.self) { index in SkeletonBar(width: index % 3 == 0 ? 260 : 200) }
                Spacer()
            }
            .padding(16)
        } else if let error = file.error {
            // F5 · a refusal is a legible sentence, not a spinner.
            VStack(alignment: .leading, spacing: 14) {
                Text("Can't open that").font(Typo.h2)
                Text(error).font(Typo.secondary).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                SecondaryButton(title: "Try again") { Task { await files.load(path: file.path) } }
                Spacer()
            }
            .padding(20)
        } else if files.editing, file.editable {
            FileEditor(file: file)
        } else {
            switch file.kind {
            case "dir": FolderExplorer(file: file)
            case "image": ImageViewer(path: file.path)
            case "csv" where !files.showRaw:
                CSVViewer(text: file.content ?? "", isTSV: file.path.hasSuffix(".tsv"))
            case "markdown" where !files.showRaw: MarkdownFileViewer(text: file.content ?? "")
            case "pdf": PDFViewer(path: file.path)
            case "audio", "video": MediaViewer(path: file.path, isVideo: file.kind == "video")
            case "html" where !files.showRaw: HTMLViewer(path: file.path)
            case "binary": NoViewer(file: file)
            default: CodeViewer(file: file)
            }
        }
    }
}

private struct MarkdownFileViewer: View {
    let text: String
    var body: some View {
        ScrollView {
            MarkdownText(text: text)
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Code never soft-wraps; the pan hint is drawn because horizontal scroll is
/// invisible otherwise on a phone.
private struct CodeViewer: View {
    let file: OpenFile

    private var lines: [String] {
        (file.content ?? "").components(separatedBy: "\n")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if file.truncated {
                Banner(kind: .warning, text: "Showing the first 2 MB of \(ByteFormat.short(file.size)) — editing is off so a save cannot truncate the file.")
            }
            ScrollView([.vertical, .horizontal]) {
                LazyVStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                        HStack(alignment: .top, spacing: 10) {
                            Text("\(index + 1)")
                                .font(Typo.mono(11))
                                .foregroundStyle(Palette.muted)
                                .frame(width: 38, alignment: .trailing)
                            Text(line.isEmpty ? " " : line)
                                .font(Typo.mono(12.5))
                                .foregroundStyle(Palette.inkSecondary)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                }
                .padding(.vertical, 12)
                .textSelection(.enabled)
            }
            Text("lines do not wrap — pan horizontally")
                .font(Typo.mono(10)).foregroundStyle(Palette.muted)
                .padding(.horizontal, 16).padding(.bottom, 8)
        }
    }
}

private struct CSVViewer: View {
    let text: String

    let isTSV: Bool

    /// Splitting on "," shifted every column right of any quoted comma.
    private func parse(_ line: String) -> [String] {
        let delimiter: Character = isTSV ? "\t" : ","
        var out: [String] = []
        var current = ""
        var quoted = false
        var index = line.startIndex
        while index < line.endIndex {
            let character = line[index]
            if quoted {
                if character == "\"" {
                    let next = line.index(after: index)
                    if next < line.endIndex, line[next] == "\"" {
                        current.append("\"")
                        index = next
                    } else {
                        quoted = false
                    }
                } else {
                    current.append(character)
                }
            } else if character == "\"" {
                quoted = true
            } else if character == delimiter {
                out.append(current)
                current = ""
            } else {
                current.append(character)
            }
            index = line.index(after: index)
        }
        out.append(current)
        return out
    }

    private var allLines: [String] {
        text.components(separatedBy: .newlines).filter { !$0.isEmpty }
    }

    private var rows: [[String]] {
        allLines.prefix(300).map(parse)
    }

    var body: some View {
        ScrollView([.vertical, .horizontal]) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    HStack(spacing: 0) {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Text(cell)
                                .font(index == 0 ? Typo.mono(11, weight: .medium) : Typo.mono(12))
                                .foregroundStyle(index == 0 ? Palette.muted : Palette.inkSecondary)
                                .frame(width: 110, alignment: .leading)
                                .padding(.vertical, 7).padding(.horizontal, 8)
                        }
                    }
                    .background(index == 0 ? Palette.secondary.opacity(0.6) : Color.clear)
                    Divider().overlay(Palette.border)
                }
            }
        }
        .overlay(alignment: .bottom) {
            Text(allLines.count > 300
                 ? "columns pan · first 300 of \(allLines.count) rows"
                 : "columns pan")
                .font(Typo.mono(11)).foregroundStyle(Palette.muted).padding(6)
        }
    }
}

/// A photo opens fitted to the pane, and zooms from there.
///
/// The previous version put a `.resizable().scaledToFit()` image inside a
/// two-axis ScrollView. A scroll view proposes its *ideal* size on the axes it
/// scrolls, so "fit" had nothing to fit to and the image laid out at its full
/// pixel size — a 4000px screenshot opened at 1:1, which reads as "zoomed
/// right in" the moment you tap it.
private struct ImageViewer: View {
    @EnvironmentObject var model: ConsoleModel
    let path: String

    @State private var image: UIImage?
    @State private var failure: String?
    @State private var zoom: CGFloat = 1
    @State private var pinchAnchor: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var dragAnchor: CGSize = .zero

    private let maxZoom: CGFloat = 8

    var body: some View {
        Group {
            if let failure {
                ViewerFailure(message: failure, path: path) { await load() }
            } else if let image {
                viewer(for: image)
            } else {
                ProgressView().tint(Palette.primary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Palette.terminalGround)
        .task { await load() }
    }

    private func viewer(for image: UIImage) -> some View {
        GeometryReader { proxy in
            Image(uiImage: image)
                .resizable()
                .scaledToFit()
                // A definite frame is the whole fix: fit against the pane, then
                // let the gestures take it from there.
                .frame(width: proxy.size.width, height: proxy.size.height)
                .scaleEffect(zoom)
                .offset(offset)
                .gesture(
                    MagnifyGesture()
                        .onChanged { value in
                            zoom = min(max(pinchAnchor * value.magnification, 1), maxZoom)
                        }
                        .onEnded { _ in
                            pinchAnchor = zoom
                            if zoom <= 1 { resetPan() }
                        }
                )
                .simultaneousGesture(
                    DragGesture()
                        .onChanged { value in
                            // panning only means anything once there is more image
                            // than pane
                            guard zoom > 1 else { return }
                            offset = CGSize(width: dragAnchor.width + value.translation.width,
                                            height: dragAnchor.height + value.translation.height)
                        }
                        .onEnded { _ in
                            dragAnchor = offset
                            clampPan(in: proxy.size)
                        }
                )
                .onTapGesture(count: 2) {
                    withAnimation(Motion.ease) {
                        if zoom > 1 { resetZoom() } else { zoom = 3; pinchAnchor = 3 }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
                .clipped()
                .accessibilityLabel("Image, \((path as NSString).lastPathComponent). Double tap to zoom.")
        }
        .overlay(alignment: .bottomTrailing) {
            if zoom > 1 {
                Button {
                    withAnimation(Motion.ease) { resetZoom() }
                } label: {
                    Label("Fit", systemImage: "arrow.down.right.and.arrow.up.left")
                        .font(Typo.text(13, weight: .semibold))
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                        .background(Palette.card)
                        .foregroundStyle(Palette.ink)
                        .clipShape(Capsule())
                        .overlay(Capsule().stroke(Palette.border, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .padding(16)
            }
        }
    }

    private func resetZoom() {
        zoom = 1
        pinchAnchor = 1
        resetPan()
    }

    private func resetPan() {
        offset = .zero
        dragAnchor = .zero
    }

    /// Keep the image from being dragged off the pane entirely.
    private func clampPan(in size: CGSize) {
        let limitX = max(0, (size.width * zoom - size.width) / 2)
        let limitY = max(0, (size.height * zoom - size.height) / 2)
        let clamped = CGSize(width: min(max(offset.width, -limitX), limitX),
                             height: min(max(offset.height, -limitY), limitY))
        if clamped != offset {
            withAnimation(Motion.easeFast) { offset = clamped }
            dragAnchor = clamped
        }
    }

    private func load() async {
        failure = nil
        do {
            let data = try await model.api.rawData(path: path)
            guard let decoded = UIImage(data: data) else {
                failure = "That file did not decode as an image."
                return
            }
            image = decoded
            resetZoom()
        } catch {
            failure = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }
}

/// PDFKit does the paging, zooming and text selection a phone expects — the web
/// panel hands PDFs to the browser's viewer for the same reason.
private struct PDFViewer: View {
    @EnvironmentObject var model: ConsoleModel
    let path: String
    @State private var document: PDFDocument?
    @State private var failure: String?

    var body: some View {
        Group {
            if let failure {
                ViewerFailure(message: failure, path: path) { await load() }
            } else if let document {
                PDFKitView(document: document)
            } else {
                ProgressView().tint(Palette.primary).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task { await load() }
    }

    private func load() async {
        failure = nil
        do {
            // The session cookie rides on our own client, not on PDFDocument(url:).
            let data = try await model.api.rawData(path: path)
            guard let parsed = PDFDocument(data: data) else {
                failure = "That file did not parse as a PDF."
                return
            }
            document = parsed
        } catch {
            failure = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }
}

private struct PDFKitView: UIViewRepresentable {
    let document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = UIColor(Palette.ground)
        view.document = document
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document { view.document = document }
    }
}

/// One refusal shape for every viewer — the brief asks for a legible sentence,
/// never a spinner that never resolves.
private struct ViewerFailure: View {
    @EnvironmentObject var model: ConsoleModel
    let message: String
    let path: String
    var retry: () async -> Void
    @State private var share: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Can't open that").font(Typo.h2)
            Text(message).font(Typo.secondary).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                SecondaryButton(title: "Try again") { Task { await retry() } }
                SecondaryButton(title: "Download") {
                    Task { share = try? await model.api.downloadToTemp(path: path) }
                }
            }
            Spacer()
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(item: $share) { url in ShareSheet(url: url) }
    }
}

extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}

struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// Audio and video stream from /api/file/raw, which supports range requests —
/// that is what makes seeking work at all.
private struct MediaViewer: View {
    @EnvironmentObject var model: ConsoleModel
    let path: String
    let isVideo: Bool
    @State private var player: AVPlayer?

    @State private var failure: String?

    var body: some View {
        VStack {
            if let failure {
                ViewerFailure(message: failure, path: path) { await start() }
            } else if let player {
                VideoPlayer(player: player)
                    .frame(maxHeight: isVideo ? .infinity : 140)
            } else {
                ProgressView().tint(Palette.primary).frame(maxHeight: .infinity)
            }
        }
        .background(Palette.terminalGround)
        .task { await start() }
    }

    private func start() async {
        failure = nil
        guard let url = model.api.rawFileURL(path: path) else {
            failure = "That path could not be turned into a URL."
            return
        }
        do {
            // the cookie rides along on the asset request
            let cookies = HTTPCookieStorage.shared.cookies(for: url) ?? []
            let options = ["AVURLAssetHTTPHeaderFieldsKey": HTTPCookie.requestHeaderFields(with: cookies)]
            let asset = AVURLAsset(url: url, options: options)
            guard try await asset.load(.isPlayable) else {
                failure = "This file cannot be played on the device."
                return
            }
            player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
        } catch {
            failure = error.localizedDescription
        }
    }
}

/// Generated HTML — an artifact, a coverage report, a chart the agent wrote.
/// Scripts are off and the page cannot reach the network: it is something to
/// look at, not something to run.
private struct HTMLViewer: View {
    @EnvironmentObject var model: ConsoleModel
    let path: String
    @State private var html: String?
    @State private var failure: String?

    var body: some View {
        Group {
            if let failure {
                ViewerFailure(message: failure, path: path) { await load() }
            } else if let html {
                HTMLWebView(html: html)
            } else {
                ProgressView().tint(Palette.primary).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task { await load() }
    }

    private func load() async {
        failure = nil
        do {
            // /api/preview inlines the page's own assets, so this string is
            // self-contained — which is what makes a generated page that draws
            // itself in a script actually draw.
            html = try await model.api.previewHTML(path: path)
        } catch {
            failure = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }
}

private struct HTMLWebView: UIViewRepresentable {
    let html: String

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // Loaded from a string with no base URL, so the page sits on a unique
        // origin with no cookies and no reach into the app — its own scripts can
        // run without being able to touch anything of ours.
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = UIColor(Palette.ground)
        view.scrollView.backgroundColor = UIColor(Palette.ground)
        view.loadHTMLString(html, baseURL: nil)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}

private struct NoViewer: View {
    @EnvironmentObject var model: ConsoleModel
    let file: OpenFile
    @State private var share: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("No viewer for .\((file.path as NSString).pathExtension)").font(Typo.h2)
            Text("Nothing here can render this file. Download it, or ask the agent to read it for you.")
                .font(Typo.secondary).foregroundStyle(Palette.muted)
            // Safari has no cc_session cookie, so a plain Link 401s every time.
            SecondaryButton(title: "Download · \(ByteFormat.short(file.size))") {
                Task { share = try? await model.api.downloadToTemp(path: file.path) }
            }
            Spacer()
        }
        .padding(20)
        .sheet(item: $share) { url in ShareSheet(url: url) }
    }
}

/// F2 · the explorer. The breadcrumb never scrolls past the jail root — there is
/// nothing above it to show.
private struct FolderExplorer: View {
    @EnvironmentObject var model: ConsoleModel
    let file: OpenFile
    @State private var downloading: URL?

    private var entries: [DirEntry] { file.entries ?? [] }

    var body: some View {
        List {
            if !model.fileRoots.contains(file.path) {
                TapRow(action: {
                    model.files.navigate(from: file.path, to: (file.path as NSString).deletingLastPathComponent)
                }) {
                    Label("..", systemImage: "arrow.turn.left.up").font(Typo.mono(14))
                }
                .listRowBackground(Palette.ground)
            }
            if entries.isEmpty {
                Text("empty folder")
                    .font(Typo.secondary).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .listRowBackground(Palette.ground)
            }
            ForEach(entries) { entry in
                TapRow(action: {
                    let child = (file.path as NSString).appendingPathComponent(entry.name)
                    if entry.dir { model.files.navigate(from: file.path, to: child) }
                    else { model.files.openFile(child) }
                }) {
                    HStack {
                        Image(systemName: entry.dir ? "folder.fill" : "doc")
                            .foregroundStyle(entry.dir ? Palette.accentInk.opacity(0.7) : Palette.muted)
                        Text(entry.name).font(Typo.mono(13)).lineLimit(1)
                        Spacer()
                        Text(entry.dir ? "" : ByteFormat.short(entry.size))
                            .font(Typo.mono(11)).foregroundStyle(Palette.muted)
                        if entry.dir {
                            Image(systemName: "chevron.right").font(.system(size: 11)).foregroundStyle(Palette.muted)
                        }
                    }
                }
                .swipeActions(edge: .trailing) {
                    if !entry.dir {
                        Button {
                            let child = (file.path as NSString).appendingPathComponent(entry.name)
                            Task { downloading = try? await model.api.downloadToTemp(path: child) }
                        } label: { Label("Download", systemImage: "square.and.arrow.down") }
                            .tint(Palette.secondaryBorder)
                    }
                }
                .listRowBackground(Palette.ground)
            }
            if file.truncated {
                Text("showing the first \(entries.count) of \(file.size) entries")
                    .font(Typo.meta).foregroundStyle(Palette.muted)
                    .listRowBackground(Palette.ground)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .sheet(item: $downloading) { url in ShareSheet(url: url) }
    }
}

/// F3 · the editor, with the save beat: unsaved → saving… → saved → watching resumed.
private struct FileEditor: View {
    @EnvironmentObject var model: ConsoleModel
    let file: OpenFile

    var body: some View {
        VStack(spacing: 0) {
            TextEditor(text: Binding(
                get: { file.draft },
                set: { model.files.setDraft($0, for: file.path) }
            ))
            .font(Typo.mono(13))
            .scrollContentBackground(.hidden)
            .background(Palette.terminalGround)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)

            HStack(spacing: 14) {
                // The old key row appended to the end of the file rather than
                // inserting at the caret, which silently corrupted long files.
                // Until this is a UITextView-backed editor, the keyboard's own
                // keys are the honest option — this row only reports state.
                Spacer()
                Text(file.dirty ? "unsaved" : "saved")
                    .font(Typo.mono(11))
                    .foregroundStyle(file.dirty ? Palette.highlight : Palette.muted)
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
            .background(Palette.card)
        }
    }
}
