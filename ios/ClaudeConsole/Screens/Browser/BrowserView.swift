import SwiftUI
import WebKit

/// The desktop web console has a Browser tab: Claude's automation browser and the
/// full-desktop stream, both served as noVNC pages. The design does not draw it —
/// it is a desktop-shaped surface — so on a phone it is a full-screen viewer with
/// an honest empty state when the server has no VNC configured.
struct BrowserView: View {
    @EnvironmentObject var model: ConsoleModel
    @State private var mode: Mode = .browser

    enum Mode: String, CaseIterable, Identifiable {
        case browser, desktop
        var id: String { rawValue }
        var title: String { self == .browser ? "Claude's browser" : "Full desktop" }
    }

    private var url: URL? {
        let raw = mode == .browser ? model.status?.novncUrl : model.status?.desktopUrl
        return raw.flatMap { $0.isEmpty ? nil : URL(string: $0) }
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker("", selection: $mode) {
                ForEach(Mode.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)
            .padding(12)

            if let url {
                VNCWebView(url: url)
                    .ignoresSafeArea(edges: .bottom)
            } else {
                EmptyStateView(
                    title: "No stream configured",
                    message: "This server has no noVNC URL set. Run deploy/enable-browser-stack.sh on the server, then set [vnc] novnc_url in config.ini."
                )
            }
        }
        .background(Palette.ground)
        .navigationTitle("Browser")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct VNCWebView: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = UIColor(Palette.ground)
        view.scrollView.backgroundColor = UIColor(Palette.ground)
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if view.url != url { view.load(URLRequest(url: url)) }
    }
}
