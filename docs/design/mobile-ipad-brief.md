# Control Cabin — mobile & iPadOS client design brief

**For:** the Figma wireframe designer
**From:** Control Cabin maintainers
**Version:** 1.0 · 2026-08-24
**Companion reading:** `docs/DEVELOPMENT.md` (the running system's real contracts). Where this
brief and that document disagree, that document wins — it describes what the server actually does.

---

## 1. What you are designing

Control Cabin is a **self-hosted web console that drives Claude Code on someone's own Linux
server**. One person, one server, one password. It is not a SaaS product and it has no
multi-tenant surface: everything is "my machine, my agent, my files".

The existing product is a desktop-first web app with four surfaces:

| Surface | What it is | Backed by |
|---|---|---|
| **Chat** | Structured conversation with Claude Code — streaming text, thinking blocks, tool cards, permission prompts, cost | Claude Agent SDK over a WebSocket |
| **Terminal** | Real PTYs, plus a permanent `claude` TUI that survives everything (tmux) | node-pty / tmux |
| **Files** | A preview panel: markdown, code, images, PDF, CSV, audio/video, folders; editable with save | REST + file watchers |
| **Config & Settings** | Editors for the real `~/.claude` files (settings.json, CLAUDE.md, skills, agents, MCP) and app settings (password, services, env keys) | REST |

You are designing **two native-feeling clients** for the same server:

- **iPhone client** — the "check in and steer" client. Read what the agent did, answer a
  permission prompt, send the next instruction, glance at a file. Usable one-handed, on a
  train, on cellular.
- **iPadOS client** — the "actually work" client. Multi-pane, keyboard- and pencil-friendly,
  Stage Manager and Split View aware. This is where someone reviews a diff, drives the
  terminal, and edits config without reaching for a laptop.

**Deliverable for this engagement: wireframes** (structure, hierarchy, states, flows) —
not final visual comps. Fidelity target: **mid-fidelity greyscale + the token palette applied
to semantic elements only** (see §7). We want to argue about information architecture and
state coverage, not gradients.

---

## 2. Who uses it, and the three jobs that matter

One persona: a developer/operator who owns the server. Assume competence — no onboarding
carousel, no tooltips explaining what a terminal is.

The three jobs, in priority order. Every screen you draw should be traceable to one:

1. **"What is my agent doing right now, and does it need me?"**
   Streaming output, a running turn, a permission prompt that blocks progress. This is the
   single most common reason the phone comes out of a pocket. Latency to answer this question
   is the product's core metric — design for *seconds*, not navigation depth.
2. **"Give it the next instruction."** Compose a message (often with a photo/screenshot
   attached), pick a slash command, queue work while a turn is running.
3. **"Look at / fix a thing."** Open a file the agent mentioned, read a diff, run one command
   in the terminal, flip a permission mode or effort level.

Anti-goals: this is not a code editor, not a git client, not a project-management tool.

---

## 3. Platform targets & frames

Design at these sizes. Every screen needs the starred ones; the rest are for the layout
specimens in §11.

**iPhone**
- ★ **393 × 852** (iPhone 16 / 15 / 14 Pro — the canonical target)
- **440 × 956** (16 Pro Max — show how the extra height is spent, not just stretched)
- **375 × 667** (SE-class floor — prove nothing breaks; the composer and the permission card
  are the two things that will)
- Landscape 852 × 393 — one frame per surface, enough to prove the composer survives with the
  keyboard up (usable height drops to ~200pt).

**iPadOS**
- ★ **1024 × 1366 portrait** and ★ **1366 × 1024 landscape** (13")
- **834 × 1194** (11" portrait)
- Multitasking widths, which are real layout breakpoints, not edge cases:
  **320pt Slide Over**, **507pt** (½ of 11"), **678pt** (⅔ of 13"). Show what collapses at each.
- Stage Manager: an arbitrary resizable window. Do not design a fixed layout — design
  **breakpoints** (see §6) and state which one each width lands in.

**Non-negotiable metrics**
- Minimum hit target **44 × 44pt**; 48pt for anything used while walking (send, stop, approve).
- Safe areas honoured on every frame — nothing under the notch/Dynamic Island, nothing under
  the home indicator, and the composer must sit above the keyboard, not behind it.
- Text inputs at **≥16pt** (below that iOS zooms the page in the web app; in native it just
  reads badly).
- Support Dynamic Type at least to **XXL** — draw one XXL specimen of the chat screen and one
  of the permission card. Streaming text and tool cards are where it hurts.

---

## 4. The system you are designing against (read this before drawing)

These are facts about the running server. They constrain the UI, and designs that ignore them
cannot be built.

1. **Everything is one WebSocket.** Chat events, terminal bytes, file-change notices and
   permission requests all arrive on one socket. It drops (phone sleeps, network changes) and
   reconnects, and on reconnect the client **replays persisted events from a cursor**. So:
   every screen needs a *reconnecting* state, and history must be able to arrive in a burst.
2. **The agent keeps running when the client is gone.** Chats live server-side. Closing the app
   does not stop the turn. A terminal PTY, by contrast, **dies with its socket** — except the
   permanent `claude` TUI in tmux, which survives and can be re-attached. The UI must be honest
   about which is which ("detach" vs "close").
3. **Streaming arrives as blocks, not a document.** One assistant message can be several blocks
   (text, thinking, tool call), streamed as deltas. Design a live buffer with a caret, and
   settled blocks that no longer animate.
4. **Permission prompts are blocking and time-sensitive.** The agent is stopped until answered.
   Options are Allow once / Allow always (with the suggested rule) / Deny. On mobile this is
   the one thing that deserves a **push notification** and a **lock-screen-answerable** design
   (see §9).
5. **Tool calls are the bulk of the transcript.** A single turn may produce dozens: Read, Edit,
   Bash, Grep, Task (subagents, which roll up under their parent). They need a compact
   collapsed form (icon + tool + one-line target + status) that expands to input/result.
6. **Chats carry three settings:** model, permission mode, and reasoning effort. The console
   ships defaults (currently opus / bypassPermissions / high). Changing effort **restarts the
   session** (history is resumed) — the UI must say so rather than pretend it is instant.
7. **Files are jailed to configured roots** (`$HOME` plus `/tmp` by default). A path outside
   them is refused by the server; the UI needs a legible refusal, not a spinner.
8. **Auth is one password**, no accounts, no OAuth, no signup. On device, that becomes: enter it
   once, store the token in the keychain, unlock afterwards with Face ID / Touch ID.
9. **Cost is visible.** Every turn reports USD. It belongs in the UI, quietly.

---

## 5. Screen inventory

Draw every screen below, each with its **default, loading, empty, error and (where marked)
streaming/offline** states. States are the deliverable — a beautiful default with no empty
state is not done.

### 5.1 Shared / entry

| # | Screen | Purpose | Must show |
|---|---|---|---|
| S1 | **Server connect** | First launch: server address + password | address field, password field, "connect", failure state (wrong password vs unreachable host — different copy), TLS/private-network note |
| S2 | **Unlock** | Returning launch | biometric prompt, fallback to password, "wrong server?" escape |
| S3 | **Chat list (home)** | The list of chats, pinned first | per row: title, working directory, relative time, live/running/error dot, pin marker; swipe actions (pin, rename, delete — delete is destructive and confirms); search; "+ New" |
| S4 | **New session sheet** | Start a chat | working-directory browser (with root shortcuts: home, /tmp), recent directories, model / permission-mode / effort pickers pre-filled from server defaults, an explicit warning when the mode is `bypassPermissions`, "Start" |
| S5 | **Connection trouble** | Socket down | non-modal banner ("reconnecting — events will replay"), and a full-screen variant for "server unreachable" with retry |

### 5.2 Chat (the heart of the product)

| # | Screen | Must show |
|---|---|---|
| C1 | **Transcript** | user bubbles, assistant prose, thinking blocks (collapsed by default, marked as thinking), tool cards, harness notices, cost; "jump to latest" when scrolled up |
| C2 | **Streaming** | live text with caret, "thinking…" / "working…" indicator, Stop affordance always reachable |
| C3 | **Tool card — collapsed & expanded** | status (pending / ok / error), tool name, one-line target (path, command), subagent count when a Task fanned out; expanded: input and result, with a "open in file panel" action for paths |
| C4 | **Permission request** | what tool, what arguments (the dangerous part must be the most legible thing on screen), Allow once / Allow always / Deny, what "always" will persist; a queued state when several arrive |
| C5 | **Composer** | multiline growing input, attach (camera / photos / files / paste), slash-command palette, Send, and **Queue** when a turn is already running; the hint copy that appears for the first few sends and then stops |
| C6 | **Session settings** | model, permission mode, effort (with "restarts this session" made plain), session id (copyable), working directory, cost, close/delete |
| C7 | **Slash-command palette** | filtered list with argument hints, keyboard- and thumb-driven |
| C8 | **Attachment tray** | thumbnails/names/sizes, remove, upload progress, and the fact that the agent receives *paths* |

### 5.3 Files

| # | Screen | Must show |
|---|---|---|
| F1 | **File viewer** | markdown rendered / raw toggle, code with syntax highlighting and horizontal scroll, image, PDF, CSV table, audio/video, "no viewer for this type → download" |
| F2 | **Folder explorer** | breadcrumb up to the root, dirs first, sizes, tap to descend |
| F3 | **Editor** | monospace editing, dirty marker, save with idle → saving → saved beat, discard-changes confirmation, "watching paused while you have unsaved edits" |
| F4 | **Open-files switcher** | the tab strip's mobile equivalent (a segmented sheet or a horizontally scrolling chip row), unsaved dots, close |
| F5 | **Refusal / too big** | path outside the allowed roots; file over the inline limit (first 2 MB shown, editing disabled) |

### 5.4 Terminal

| # | Screen | Must show |
|---|---|---|
| T1 | **Terminal** | the grid, session tabs (with the permanent `claude` one marked), font-size control, and a **key bar** (esc, tab, ^C, ^D, ^R, ^L, arrows, ⇧tab) because a soft keyboard has none of those |
| T2 | **Attach / detach** | "detach keeps it running" vs "close ends it" — different copy, different weight |
| T3 | **Hardware keyboard (iPad)** | what changes when a physical keyboard is attached: no key bar, shortcut hints |

### 5.5 Config & settings

| # | Screen | Must show |
|---|---|---|
| G1 | **Config center** | the scoped editors (settings.json user/project/local, CLAUDE.md, skills, agents, MCP servers) as a navigable list rather than desktop tabs; a sticky save bar; conflict/error surface |
| G2 | **App settings** | password change, env keys (masked, tail visible), service health (running/failed + restart), app/CLI versions |
| G3 | **Destructive confirmations** | delete chat, delete skill, restart service — one pattern, reused |

### 5.6 Notifications & background

| # | Screen | Must show |
|---|---|---|
| N1 | **Permission push** | lock-screen and banner form, with actions (Allow once / Deny) where the platform permits |
| N2 | **Turn finished / stalled push** | "your turn finished" and "no output for 3 minutes — probably a usage limit" |
| N3 | **Notification settings** | which of the above are on |

---

## 6. Navigation & layout model

### iPhone
Recommended (argue with us if you disagree, but bring the alternative drawn):

- **Tab bar** with three tabs: **Chats**, **Terminal**, **Settings** (config lives under
  Settings). Files are *not* a tab — files always open from a chat, as a sheet.
- Chats tab is a **navigation stack**: list → chat → (sheet) session settings.
- **Files as a sheet over the chat** (large detent, draggable to full, dismissible) — the file
  a message mentioned belongs to that message, not to a separate place.
- The composer is **pinned above the keyboard**, always visible in the chat.
- Permission requests appear **inline in the transcript** *and* as a **sticky bar** when they
  are off-screen: "1 approval needed ↓".

### iPadOS
- **Three-column** when width allows: sidebar (chats) · transcript · inspector (files or
  session settings). Sidebar collapsible; inspector on-demand.
- Breakpoints — state which layout each width uses on the frame itself:
  - **≥1024pt** → three columns
  - **~700–1023pt** → two columns (sidebar overlays as a drawer; inspector becomes a sheet)
  - **<700pt** → the iPhone layout, unchanged (this is Slide Over and half-screen Split View)
- Keyboard: `⌘K` command palette, `⌘N` new chat, `⌘⏎` send, `⌘1..3` panes, `⎋` dismiss.
  Draw a shortcuts sheet.
- Pointer/trackpad: hover states are allowed on iPad but must never *hide* anything essential;
  everything reachable by hover must also be reachable by long-press.

---

## 7. Design language & tokens

The existing UI is deliberately editorial: paper-and-ink, green-tinged near-black with cream
ink. Keep that identity; do not introduce a new one.

**Colour (dark is the primary and currently only theme).** Use these as Figma variables, named
exactly as below. A light mode is welcome as a *proposal*, in its own page, clearly marked
speculative.

| Token | Hex | Use |
|---|---|---|
| `background` | `#121715` | app ground |
| `card` | `#191F1D` | panels, sheets, rows |
| `foreground` | `#EAE5DC` | primary text |
| `muted-foreground` | `#A39C8F` | secondary text, metadata |
| `secondary` | `#262C2A` | inert chips, inputs |
| `secondary-foreground` | `#DAD4C8` | text on secondary |
| `accent` | `#29322F` | hover/selected row |
| `accent-foreground` | `#9FC6B2` | text on accent, links |
| `primary` | `#85B79E` | primary action, "connected", success dot |
| `primary-foreground` | `#121715` | text on primary |
| `highlight` | `#CEAE64` | attention, running, unsaved, warnings |
| `destructive` | `#CB5E4D` | errors, delete, bypass warning |
| `border` | `#2F3734` | hairlines |
| `input` | `#38423F` | input borders |
| `ring` | `#6EAA8C` | focus ring |

Terminal surface is its own thing: background `#121714`, text `#E6DDD0`, cursor `#8FBFA8`,
selection `#D9A83E` at 27%.

**Type**
- Headings / titles: **Fraunces** (variable serif). This is the brand voice — used for screen
  titles, empty-state headlines, "thinking…".
- UI text: the platform sans (SF Pro). Do not ship a custom UI sans.
- Code, paths, terminal, session ids: **JetBrains Mono**.
- Suggested scale (pt): 28/22 titles · 17 body · 15 secondary · 13 metadata · 12 chips. Never
  below 12, and never below 16 in a text input.

**Shape & depth**
- Corner radius 6pt for controls and cards; 12–16pt for sheets. No pill buttons.
- Elevation by border + background step, not big shadows. Sheets may use one soft shadow.
- One texture allowance: the web app has a 5%-opacity paper grain over everything. Propose
  keep-or-drop for native; do not silently drop it.

**Motion**
- Durations 150 / 220 / 320ms, easing `cubic-bezier(0.2, 0, 0, 1)`.
- Animate opacity and transform only.
- Streaming text must never re-animate per delta — the caret is the only moving thing.
- Everything respects Reduce Motion.

**Icons:** Phosphor (the web app uses it; it has the same weights as SF Symbols' spirit).
No emoji anywhere in the UI.

---

## 8. Content & copy rules

- **Never show a raw session id as a title.** Fall back: chat title → first prompt (truncated)
  → "Untitled · 9m ago".
- Home paths shorten to `~/…`.
- Lifecycle events are **soft notices**, not errors: "the session process ended — restarted it
  automatically, just keep chatting" is a note, not a red alert. Only genuine failures are red.
- Say what a control will do to the running session. Effort changes restart it; permission-mode
  changes do not.
- Numbers: cost with 4 decimals, sizes in B/KB/MB, times as relative ("9m ago") with the
  absolute value one tap away.

---

## 9. Notifications (design this properly, it is the reason to have a phone client)

Three classes, and they are not equal:

1. **Blocking** — permission requested. Time-critical: the agent is idle until answered.
   Interruptive by default; actionable from the notification if the platform allows.
2. **Progress** — turn finished, turn stalled ("no output for 3 min — usually a usage limit").
   Interruptive only if the user asked for it.
3. **Ambient** — chat errored, service down. Passive.

Draw: lock screen, banner, notification-settings screen, and the **in-app landing state** for
each (tapping a permission notification must land on that prompt, not on a list).

---

## 10. Accessibility

- VoiceOver: every tool card reads as "tool, target, status"; the streaming region is a polite
  live region; the permission card is a focus trap until answered.
- Dynamic Type to XXL, with the two specimens named in §3.
- Contrast: body text ≥ 4.5:1, large text and non-text indicators ≥ 3:1 against their own
  background. The status dots in particular must not be the only carrier of state — pair colour
  with shape or text.
- Reduce Motion, Reduce Transparency, Bold Text, and a 44pt minimum everywhere.

---

## 11. Figma file structure & conventions

One file, named `Control Cabin — Mobile & iPad (wireframes)`. Pages, in this order:

1. **00 · Cover** — what this is, version, changelog.
2. **01 · Foundations** — colour variables, type scale, spacing, radii, motion notes, icon set.
3. **02 · Components** — the component library (§12), with variants and named states.
4. **03 · iPhone flows** — one section per flow, frames left-to-right in narrative order.
5. **04 · iPad layouts** — the three breakpoints plus the multitasking widths.
6. **05 · States & edge cases** — loading / empty / error / offline / permission-queued /
   Dynamic-Type-XXL / long-path / 500-tool-turn.
7. **06 · Notifications** — lock screen, banners, settings.
8. **07 · Explorations** — anything speculative (light mode, alternative navigation), clearly
   fenced off.
9. **99 · Archive** — nothing deleted, everything superseded.

Conventions:
- **Variables** for every colour, spacing step and radius. No raw hexes on layers.
- **Auto-layout everywhere**; frames must survive being resized ±30% without breaking. We will
  test this.
- Naming: `[platform]/[surface]/[screen]-[state]` — e.g. `iphone/chat/transcript-streaming`,
  `ipad/files/editor-dirty`.
- Every frame gets a **note** (Figma comment or a sticky in the section) naming: the job from
  §2 it serves, the states it covers, and anything it assumes about the backend.
- Prototype only the three flows in §13. Do not prototype the whole app.

---

## 12. Component library (minimum set)

Each with variants and states. States are: default, pressed, disabled, loading, error, selected.

- **Chat row** (list): running / idle / errored / pinned / unread.
- **Message bubble** (user) and **prose block** (assistant).
- **Thinking block**: collapsed / expanded / live.
- **Tool card**: pending / success / error; collapsed / expanded; with-subagents variant.
- **Permission card**: single / queued (n more); allow-once / allow-always / deny.
- **Composer**: idle / typing / running (Queue) / uploading / with-attachments / palette-open.
- **Setting select** (model / permission mode / effort), including the "dangerous" style for
  `bypassPermissions` and the "restarts session" annotation for effort.
- **File tab chip**: active / dirty / closing.
- **Viewer chrome**: title, live badge, raw/rendered toggle, edit, save, close.
- **Terminal key bar** key.
- **Banner / notice**: info · warning (highlight) · error (destructive) · reconnecting.
- **Empty state**: icon + serif headline + one line of guidance.
- **Skeletons**: transcript, list rows, file lines.
- **Confirmation sheet** (destructive).
- **Status dot**: connected / reconnecting / running / error — with its non-colour pairing.

---

## 13. Flows to prototype

1. **Answer a blocking permission from the lock screen** → notification → app opens on the
   prompt → Allow always → the rule that gets persisted is visible → the turn resumes.
2. **Start a chat and steer it**: home → + New → pick directory (including `/tmp`) → set effort
   → send a message with a photo attached → watch it stream → open a file it mentions → jump
   back to the transcript.
3. **iPad, keyboard-driven**: three-column layout → `⌘N` → type → `⌘⏎` → tool card expands →
   inspector shows the file → edit and save → `⌘2` back to the transcript.

---

## 14. Explicitly out of scope

Multi-user/roles, cloud sync, in-app billing, a full code editor, git UI, project management,
light mode as a shipped requirement (proposal only), watch/TV clients, and any redesign of the
existing desktop web layout beyond what §6 implies.

---

## 15. Open questions for the designer to raise (do not silently decide)

1. Is Terminal a tab on iPhone, or a mode inside a chat? (We lean tab; convince us either way.)
2. Should the file sheet be per-chat or global? (Per-chat matches the mental model, costs state.)
3. How much of the tool-call stream should a phone show by default — everything, or a
   "summary + expand"? Draw both for one dense turn.
4. Does the permanent `claude` TUI deserve its own first-class screen, given it survives
   everything?
5. What is the right resting state when nothing is running — the chat list, or the last chat?

---

## 16. Definition of done

- Every screen in §5, each with the states named there.
- iPhone frames at 393 and 375 wide; iPad at all breakpoints in §3 including the three
  multitasking widths.
- The component library in §12, built with variables and auto-layout.
- The three prototypes in §13.
- Two Dynamic-Type-XXL specimens and one landscape-with-keyboard specimen.
- A one-page handoff note listing every assumption you made about server behaviour, so we can
  check it against `docs/DEVELOPMENT.md` before anyone writes Swift.
