# Control Cabin — iOS & iPadOS client

Swift 6 / SwiftUI, built from the wireframe brief in
[`docs/design/mobile-ipad-brief.md`](../docs/design/mobile-ipad-brief.md). It
speaks the same protocol as the web console — see `docs/DEVELOPMENT.md` for the
contracts.

```bash
open ios/ClaudeConsole.xcodeproj      # Xcode 26+, iOS 17 deployment target
```

One package dependency (SwiftTerm, for the terminal) and one vendored asset
(`Resources/mermaid.min.js`, ~3.5 MB — see Markdown below). The project uses a
file-system synchronized group, so new files under `ClaudeConsole/` are picked
up without touching the project file.

## Looking at it without a server

```bash
xcodebuild -project ios/ClaudeConsole.xcodeproj -scheme ClaudeConsole \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
xcrun simctl launch booted com.example.claudeconsole -cc-demo 1 -cc-screen chat
```

`-cc-demo 1` seeds the sample transcript from the design canvas; `-cc-screen`
takes one of `chat · permission · terminal · settings · files · newchat` and
lands directly on that screen. Adding `-cc.host <url>` points demo mode at a
real (or stubbed) server, which is how the file viewers get exercised against
actual bytes. Neither flag changes how the app talks to a real
server, and neither is reachable from the UI.

## Installing on your own iPhone

**No paid account is needed to run it on your phone.** A free Apple ID signs it;
what the $99/year Apple Developer Program buys is listed at the bottom.

### Once, on the Mac

1. Xcode → Settings → Accounts → **+** → Apple ID. A normal, free Apple ID works;
   it becomes a "Personal Team".
2. Open `ios/ClaudeConsole.xcodeproj`. The first open resolves **SwiftTerm** and
   asks you to trust its build plugin — click **Trust & Enable**, or the build
   fails with "Validate plug-in SwiftTermBuildInfoPlugin".
3. Select the **ClaudeConsole** target → **Signing & Capabilities**:
   - tick **Automatically manage signing**
   - **Team** → your Personal Team
   - **Bundle Identifier** → change `com.example.claudeconsole` to something
     nobody else has registered, e.g. `com.<yourname>.claudeconsole`. Free
     provisioning registers the id to your team, so a collision just fails.

### Once, on the iPhone

4. Settings → **Privacy & Security** → **Developer Mode** → on → reboot
   (iOS 16+ refuses to run development builds without it).
5. Plug the phone in, unlock it, tap **Trust This Computer**.
6. In Xcode pick the phone as the run destination and press **⌘R**.
7. First launch will refuse to open: Settings → **General** → **VPN & Device
   Management** → your Apple ID → **Trust**.

### Before it can reach the server

8. If your console lives on a Tailscale (or other VPN) address, the phone
   needs that VPN app **installed and connected** to the same network. On the
   same Wi-Fi you can instead use the server's LAN address. The connect screen
   starts empty; set `CCDefaultServerAddress` in `Info.plist` to prefill it for
   your own builds.
9. iOS asks once for **Local Network** permission — allow it, or the connection
   fails with no obvious reason.

### What "free" costs you

| | Free Apple ID | Developer Program ($99/yr) |
|---|---|---|
| Runs on your own phone | yes | yes |
| Signing validity | **7 days**, then re-plug and ⌘R | 1 year |
| Apps installed at once | 3 | 100+ |
| Install without a cable | no | yes, via TestFlight |
| **Remote push** (a permission prompt waking a closed app) | **no** | yes |

The last row is the one that matters for this app: notifications are what
justify a native client at all. On a free account `Notifications` still posts
every class correctly — including the lock-screen permission actions — but only
while the app is running or recently backgrounded. Waking a fully closed app
needs APNs, which needs the paid program *and* a server-side sender that does
not exist yet (see Known gaps).

If the weekly re-signing is annoying and push does not matter yet, the responsive
web console at the same address is a home-screen bookmark away and needs none of
this.

## Layout

| Width | Layout |
|---|---|
| ≥ 1024pt | three columns — chats · transcript · inspector |
| 700–1023pt | two columns; the inspector becomes a sheet |
| < 700pt | the iPhone layout verbatim, tab bar included (this is Slide Over) |

The inspector is one slot: the file sheet **or** session settings, never both.

## What maps to what

| Design board | Files |
|---|---|
| S1–S2 · connect, unlock | `Screens/Entry/` |
| S3–S4 · chat list, new session, directory browser | `Screens/Chats/` |
| S5 · connection trouble | `Screens/Entry/ConnectionTroubleView.swift` |
| C1–C8 · transcript, tool cards, permissions, composer, session settings | `Screens/Chat/` |
| Markdown · prose, tables, code, mermaid diagrams | `Screens/Chat/MarkdownText.swift`, `MermaidDiagramView.swift` |
| F1–F5 · viewer, editor, explorer, switcher, limits | `Screens/Files/FileSheet.swift` |
| T1–T3 · terminal, key bar, detach vs kill | `Screens/Terminal/` |
| G1–G3 · config centre, app settings, confirmations | `Screens/Config/` |
| N1–N3 · notification classes and settings | `Push/Notifications.swift`, `Screens/Config/SettingsView.swift` |
| Browser / desktop (not drawn — desktop-shaped) | `Screens/Browser/BrowserView.swift` |
| iPad breakpoints, ⌘ shortcuts | `iPad/AdaptiveRoot.swift` |
| Today · briefing, quest, todos, calendar (not drawn — ported from the web console's Today page) | `Screens/Today/TodayView.swift`, `State/TodayModel.swift` |
| News · the collector's archive and the reading list (not drawn — ported from the web console's News page) | `Screens/Today/NewsArchiveView.swift`, `State/NewsModel.swift` |
| Appearance · light/dark + Paper & ink / Graphite / Harbor (not drawn — ported from the web console) | `Design/Palette.swift`, `Screens/Config/SettingsView.swift`'s `AppearanceSection` |
| Foundations | `Design/` |

## Markdown and diagrams

`MarkdownText` renders the block structure `AttributedString(markdown:)` will not
(headings, lists, quotes, rules, tables) and turns inline code that looks like a
path into a tap target for the file sheet.

A ```` ```mermaid ```` fence becomes the diagram it describes, in the transcript
and in the file sheet alike — the same rule as the web console's `pre` override.
There is no Swift mermaid, so `MermaidDiagramView` runs the real library in a
`WKWebView` against a bundled shell (`Resources/mermaid-shell.html` +
`mermaid.min.js`). Vendored rather than fetched, so a diagram still draws with no
tailnet, like the rest of a file already in the sheet.

Its three rules match `web/src/components/Mermaid.tsx` exactly, because the same
document has to look the same on both clients:

- **parse before rendering** — a half-written fence falls back to its own source
  as a code block, never an error;
- **theme from the app's tokens** — a `WKWebView` cannot resolve one any more
  than xterm can, so they go over as hex (`Color.hexString`) and a palette change
  re-renders;
- **repaint the author's fills** — a diagram that says `style F fill:#ffe0e0`
  was written for a white page, and that fill beats any theme variable while the
  label keeps the theme's near-white ink. Every node's rendered fill is measured,
  and only labels that actually fail 4.5:1 are re-inked, to a palette colour.

Tapping a diagram opens it full screen, where it renders at natural size and
pans — a dense flowchart scaled to a phone's width is not readable.

## Deep links

`claudeconsole://chat/<chatId>` · `//openfile?path=<abs path>` · `//terminal` ·
`//browser` · `//settings`. A permission notification uses the first one so a tap
lands on the prompt that raised it; the rest make the app drivable for testing
without touching the UI (`xcrun simctl openurl booted "claudeconsole://terminal"`).

## Known gaps

- **Push is local-only.** `Notifications` posts every class with the right
  categories and lock-screen actions, and answering a permission from the
  notification works without the chat being open. Waking a *closed* app needs
  APNs — a paid Apple Developer account plus a server-side sender that does not
  exist yet. `serverPushAvailable` is the flag for it; nothing sets it true.
- **Dynamic Type is not fully wired.** The type floor is 12pt (16pt in inputs)
  and the worst contrast pairs are gone, but there is no `@ScaledMetric`, and a
  few containers are still fixed-size (CSV cells, the iPad inspector), so XXL
  will clip in places.
- **The config centre reads and edits; it does not manage.** Settings scopes go
  through `/api/config/settings` (so the server's JSON and schema checks apply),
  CLAUDE.md lists every scope, and skills/agents/MCP are listed with their
  file-backed entries editable — but creating and deleting them is still the web
  console's job.
- **One window.** `UIApplicationSupportsMultipleScenes` is off: the app keeps a
  single shared model, so two Stage Manager windows would share the active chat,
  the tab and the file sheet.
- **Fraunces and JetBrains Mono are not bundled** — the system serif and
  monospace stand in. Add the files to the target and change the two `custom`
  calls in `Design/Typography.swift`.
- **Today has no live updates.** The web console debounces the server's
  `planner.changed` / `briefing.*` WebSocket broadcasts to refetch; this screen
  instead refetches on tab appearance, pull-to-refresh, and after its own
  mutations. Fine for one device open at a time; a second device (or the web
  console) changing something will not appear here until the next refresh.
- **No briefing settings.** Today reads and acts on the briefing —
  regenerate, accept/swap/finish the quest, mark items read, save to the
  reading list, thumbs, steer it with a standing note, reflect, todos, local
  calendar events — but changing *what* the briefing is about (topics, tone,
  sources, the collector's own schedule and instructions) or subscribing an ICS
  feed is still the web console's job: the same "reads and edits; does not
  manage" line the config centre draws.
- **The model-made briefing "art"** (a per-day abstract drawing derived from a
  hue/saturation the model picks, drawn as SVG shapes on the web) is decoded
  from the server's JSON but not rendered — the hero card always shows one of
  the twelve *named* themes' colours instead. A `Briefing.palette`/`.art` are
  there in `Model/Models.swift` for whoever wants to add a `Canvas`-based
  renderer.
- **News is read-only about itself.** The archive browses collected days and
  the reading list, marks items read and saved, and can kick off a collection
  ("Collect now" / "Top up today") — but the collector's settings (hour,
  counts, topics, the editable instructions) are the web console's.
