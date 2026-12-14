import SwiftUI
import WebKit

/// ```mermaid fences, drawn.
///
/// The iOS half of `web/src/components/Mermaid.tsx`. There is no Swift mermaid,
/// so this is the real library in a `WKWebView` — the bundle is vendored at
/// `Resources/mermaid.min.js` (~3.5 MB) rather than fetched, so a diagram draws
/// on a train with no tailnet, exactly like the rest of a file already
/// downloaded into the sheet.
///
/// The rules match the web's, because the same document has to look the same on
/// both: parse before rendering (a half-written fence shows its source, never an
/// error), theme from the app's own tokens, and a repaint pass for fills the
/// diagram's author hard-coded for a white page. All three live in
/// `Resources/mermaid-shell.html`; this file is the Swift side of that contract.
struct MermaidDiagram: View {
    let source: String

    @State private var height: CGFloat = 60
    @State private var failed = false
    @State private var zoomed = false

    var body: some View {
        if failed {
            // Same fallback as the web: a diagram that will not parse is still
            // the text it was written as, and reads as a code block, not a
            // failure. A streaming fence lands here until its last line.
            CodeBlock(code: source, language: "mermaid")
        } else {
            MermaidWebView(source: source, fit: true, height: $height, failed: $failed)
                .frame(height: height)
                .frame(maxWidth: .infinity)
                .background(Palette.card)
                .clipShape(RoundedRectangle(cornerRadius: Metrics.radius))
                .overlay(RoundedRectangle(cornerRadius: Metrics.radius).stroke(Palette.border, lineWidth: 1))
                .overlay(alignment: .topTrailing) {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Palette.muted)
                        .padding(6)
                        .background(Palette.secondary, in: RoundedRectangle(cornerRadius: 4))
                        .padding(6)
                        .allowsHitTesting(false)
                }
                // A dense diagram scaled to a phone's width is unreadable — the
                // whole screen is the only place it can be read, so the card is
                // a button to it.
                .contentShape(Rectangle())
                .onTapGesture { zoomed = true }
                .accessibilityLabel("Diagram. Double tap to open it larger.")
                .accessibilityAddTraits(.isButton)
                .sheet(isPresented: $zoomed) { MermaidZoomSheet(source: source) }
        }
    }
}

/// Full screen, natural size, pinch and pan — the counterpart of the web's
/// zoom overlay.
private struct MermaidZoomSheet: View {
    let source: String
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 0
    @State private var failed = false

    var body: some View {
        NavigationStack {
            MermaidWebView(source: source, fit: false, height: $height, failed: $failed)
                .background(Palette.ground)
                .navigationTitle("Diagram")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
    }
}

// MARK: - The web view

private struct MermaidWebView: UIViewRepresentable {
    let source: String
    /// `true` scales the diagram to the view's width (the transcript); `false`
    /// renders it at natural size so the zoom sheet can pan and pinch it.
    let fit: Bool
    @Binding var height: CGFloat
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "cc")
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        // The card behind it is SwiftUI's; the page must not paint its own.
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        // In the transcript the view is sized to its content and the *list*
        // scrolls; a scroll view here would fight it for every vertical drag.
        // A wide diagram still pans, because the page's own `overflow-x` box is
        // an inner scroller the outer gesture never claims.
        web.scrollView.isScrollEnabled = !fit
        web.scrollView.bounces = !fit
        context.coordinator.load(into: web)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.renderIfNeeded(in: web)
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cc")
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var parent: MermaidWebView
        private weak var web: WKWebView?
        private var loaded = false
        /// What the page was last rendered with. The theme is part of it, so a
        /// palette change repaints instead of leaving last night's colours.
        private var rendered: String?

        init(_ parent: MermaidWebView) { self.parent = parent }

        func load(into web: WKWebView) {
            self.web = web
            guard let shell = Bundle.main.url(forResource: "mermaid-shell", withExtension: "html") else {
                DispatchQueue.main.async { self.parent.failed = true }
                return
            }
            web.loadFileURL(shell, allowingReadAccessTo: shell.deletingLastPathComponent())
        }

        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            renderIfNeeded(in: web)
        }

        /// The render key: source + fit + every token the diagram is drawn with.
        private var key: String {
            let t = AppearanceStore.shared.tokens
            return [parent.source, parent.fit ? "fit" : "full", t.card.hexString, t.foreground.hexString,
                    t.secondary.hexString, t.accent.hexString, t.background.hexString].joined(separator: "\u{1}")
        }

        func renderIfNeeded(in web: WKWebView) {
            guard loaded else { return }
            let next = key
            guard next != rendered else { return }
            rendered = next
            let tokens = AppearanceStore.shared.tokens
            guard let src = MermaidPayload.json(parent.source),
                  let vars = MermaidPayload.json(MermaidPayload.themeVariables(tokens)),
                  let ink = MermaidPayload.json([
                      "theme": tokens.foreground.hexString,
                      "ground": tokens.background.hexString,
                  ])
            else { return }
            web.evaluateJavaScript("window.ccRender(\(src), \(vars), \(ink), \(parent.fit));")
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any] else { return }
            if body["ready"] != nil { return }
            if body["ok"] as? Bool == true {
                let h = body["height"] as? Double ?? 0
                // A wildly tall diagram is still better panned than scaled to
                // nothing, and the zoom sheet is one tap away either way.
                parent.height = max(60, min(CGFloat(h), 1400))
                parent.failed = false
            } else {
                parent.failed = true
            }
        }
    }
}

// MARK: - The payload

/// Turning Swift values into the JavaScript arguments the shell expects, and
/// the app's tokens into mermaid's `base` theme.
private enum MermaidPayload {
    static func json(_ value: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
              let text = String(data: data, encoding: .utf8)
        else { return nil }
        return text
    }

    /// The same mapping as the web's `themeVariables()`, from the same roles —
    /// so a diagram in the file sheet and the same diagram in the browser are
    /// the same picture.
    static func themeVariables(_ t: ThemeTokens) -> [String: Any] {
        let dark = AppearanceStore.shared.resolvedIsDark
        let background = t.card.hexString
        let ink = t.foreground.hexString
        let border = t.border.hexString
        let secondary = t.secondary.hexString
        let accent = t.accent.hexString
        let accentInk = t.accentForeground.hexString
        let muted = t.mutedForeground.hexString
        let primary = t.primary.hexString
        let highlight = t.highlight.hexString
        let destructive = t.destructive.hexString

        return [
            // A real boolean: mermaid branches on this, and "false" is truthy.
            "darkMode": dark,
            "background": background,
            "fontFamily": "-apple-system, BlinkMacSystemFont, system-ui, sans-serif",
            "fontSize": "13px",

            // nodes
            "primaryColor": secondary, "primaryTextColor": ink, "primaryBorderColor": border,
            "secondaryColor": accent, "secondaryTextColor": accentInk, "secondaryBorderColor": border,
            "tertiaryColor": background, "tertiaryTextColor": ink, "tertiaryBorderColor": border,
            "mainBkg": secondary, "nodeBorder": border, "nodeTextColor": ink,
            "textColor": ink, "titleColor": ink,

            // edges
            "lineColor": muted, "edgeLabelBackground": background, "labelBackground": background,
            "labelBoxBkgColor": secondary, "labelBoxBorderColor": border, "labelTextColor": ink,

            // clusters
            "clusterBkg": background, "clusterBorder": border,

            // sequence
            "actorBkg": secondary, "actorBorder": border, "actorTextColor": ink, "actorLineColor": muted,
            "signalColor": ink, "signalTextColor": ink,
            "noteBkgColor": accent, "noteBorderColor": border, "noteTextColor": accentInk,
            "activationBkgColor": accent, "activationBorderColor": border, "sequenceNumberColor": background,

            // gantt / state / class
            "altBackground": background, "gridColor": border, "todayLineColor": highlight,
            "taskBkgColor": secondary, "taskTextColor": ink, "taskTextOutsideColor": ink,
            "taskTextDarkColor": ink, "taskBorderColor": border,
            "activeTaskBkgColor": accent, "activeTaskBorderColor": primary,
            "doneTaskBkgColor": background, "doneTaskBorderColor": border,
            "critBorderColor": destructive, "critBkgColor": destructive,

            // pie / journey
            "pie1": primary, "pie2": highlight, "pie3": accentInk, "pie4": muted,
            "pieTitleTextColor": ink, "pieSectionTextColor": background,
            "pieStrokeColor": border, "pieOuterStrokeColor": border,

            // git graph
            "git0": primary, "git1": highlight, "git2": accentInk, "git3": destructive,
            "gitBranchLabel0": background, "gitBranchLabel1": background,
            "commitLabelColor": ink, "commitLabelBackground": background,
        ]
    }
}
