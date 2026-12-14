# Control Cabin

**An unofficial, self-hosted web UI for [Claude Code](https://claude.com/claude-code).**

Run the Claude Code CLI on a machine you own and drive it from any browser on your private network:
structured chat with a real permission UI, a persistent tmux terminal, a live file panel, editors for
the actual `~/.claude` configuration files, and a native iPhone/iPad client.

**Runs on your own Claude Code login.** It drives the unmodified `claude` CLI that you installed and
signed in to yourself, through Anthropic's own `/login` flow, with your own Claude plan or API key.
Control Cabin never asks for, reads, stores or relays Claude credentials. See
[Your Claude plan and Anthropic's terms](#your-claude-plan-and-anthropics-terms).

> Some internal names (the `claude-console` service and config folder, the iOS `ClaudeConsole`
> target) come from the project's private history. Control Cabin is not Anthropic's "Claude Console"
> (platform.claude.com) and has nothing to do with it.

## Screenshots

<p align="center">
  <img src="docs/media/demo.gif" width="100%" alt="A message is sent; Claude streams a diagram, two subagents run in the dock and on the shelf, the turn completes and the robot crew cheers, then the theme switches to light">
  <br>
  <sub>20-second demo &middot; <a href="docs/media/demo.mp4">MP4 version</a></sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/media/hero-dark.jpg" alt="Chat mid-answer in the dark Aurora theme, with the robot crew and the running-agents dock"><br><sub>A turn in progress (dark, Aurora): the crew in the gutters, two subagents in the dock, one opened on its live steps.</sub></td>
    <td width="50%" valign="top"><img src="docs/media/hero-light.jpg" alt="The same chat in the light theme"><br><sub>The same chat in the light theme.</sub></td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/media/file-panel.jpg" alt="File panel showing a TypeScript file next to the chat, with an inline diff on an edit card"><br><sub>The file panel beside the chat, and an edit's inline diff.</sub></td>
    <td valign="top"><img src="docs/media/review.jpg" alt="Review view listing changed files with a diff"><br><sub>Review: every uncommitted change in the project, file by file.</sub></td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/media/config-skills.jpg" alt="Config Skills tab with a skill open in the editor"><br><sub>Config &rarr; Skills: the real <code>~/.claude/skills</code> files, editable.</sub></td>
    <td valign="top"><img src="docs/media/settings-appearance.jpg" alt="Settings Appearance with theme, palette and scene options"><br><sub>Settings &rarr; Appearance: theme, palette and the robot crew.</sub></td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/media/terminal.jpg" alt="Web terminal showing git status and a diff in a demo project"><br><sub>The persistent terminal, opened in the chat's folder.</sub></td>
    <td valign="top" align="center"><img src="docs/media/phone.jpg" width="260" alt="Phone layout with three robot heads peeking over the composer"><br><sub>On a phone, the crew peeks over the composer.</sub></td>
  </tr>
</table>

## Features

- **Chat on the Claude Agent SDK.** Streaming answers, thinking blocks and tool cards (with inline
  diffs for edits). Permission requests become allow / always-allow / deny cards, and an
  `ExitPlanMode` request renders the plan for approval. Switch model, permission mode or effort
  mid-chat, queue messages while Claude works, interrupt, branch or retry from any turn, and restore
  files to an earlier message (file checkpoints). Every event is stored in SQLite, so a reload, a
  restart or a reconnect replays the exact conversation, and crashed chat processes revive on
  their own.
- **Running-agents dock.** A sticky strip above the composer lists every subagent, background shell
  and monitor with its prompt and live steps, plus the context meter and usage-limit state. Each
  one can be expanded, jumped to, or stopped.
- **Persistent terminal.** xterm.js over a PTY. A tmux session (`claude-main`) holds a permanent
  `claude` TUI that survives page reloads, a closed laptop and network drops; the web terminal only
  attaches and detaches viewers. Ad-hoc shells too, with a touch key row on phones.
- **File panel.** Paths mentioned in chat become chips that open a side panel: markdown, code (a
  CodeMirror editor with save and conflict detection), HTML, images, PDF, CSV, audio/video, folders,
  and mermaid diagrams. Changes on disk appear within a second.
- **Config center for `~/.claude`.** Edit the real files Claude Code reads: `settings.json` at every
  scope, `CLAUDE.md` and rules, skills, subagents, slash commands, per-project memory, and MCP
  servers (through the `claude mcp` CLI). Writes are whitelisted and atomic; credentials and
  transcripts are refused.
- **Workspaces, search and review.** Pin folders as workspaces, find files by fuzzy name, search
  every Claude Code transcript (SQLite FTS5), and review uncommitted git changes across one repo or
  a folder of repos, then hand them to Claude.
- **The robot crew.** Three small robots live in the chat's side gutters and react to what Claude is
  doing: idle, working, waiting on you. They never paint over text, respect reduced motion, and can
  be paused or turned off.
- **Themes and palettes.** System, light or dark mode across four palettes (Aurora, Paper & ink,
  Graphite, Harbor), with the terminal, code blocks and diagrams following the theme. Stored per
  device.
- **Morning briefing and news (optional, off until you turn it on).** A scheduled news collector searches the web once a day
  per topic and writes a markdown file per day; a briefing then curates it into a personal page
  with a quest, todos, calendar (local events plus ICS subscriptions), a short lesson, a reflection
  question and progress. Topics, tone, sources and standing instructions are all yours to set.
- **Settings.** Change the login password, manage keys in the secrets file (masked), start and stop
  the systemd units, and run monthly housekeeping of the app's own state folder.
- **Extras.** VS Code (`code serve-web`) in a Code tab behind the same login; a watchable automation
  browser and an optional full-desktop stream over noVNC; an opt-in "continue with API" fallback for
  when the subscription hits its limit; browser notifications.
- **iPhone and iPad app.** A SwiftUI client (`ios/`) that speaks the same protocol: chats,
  permission prompts with lock-screen actions (while the app is running), terminal, files, config,
  Today and News. See [`ios/README.md`](ios/README.md).

## Requirements

- **Linux with systemd user services.** The installer renders `systemd --user` units and enables
  linger so they survive logout. (The server code also has handling for macOS hosts, but there is
  no installer or service setup for macOS.)
- **Node.js 22 or newer**, npm, and a C/C++ toolchain for the native modules (`node-pty`,
  `better-sqlite3`, `argon2`), e.g. `build-essential` and `python3` on Debian/Ubuntu.
- **The Claude Code CLI, installed and already logged in** on that machine (run `claude`, then
  `/login`). Every chat runs under that login; the app adds no login of its own for Claude. By
  default it looks for `~/.local/bin/claude`, then `claude` on `PATH`.
- **tmux**, for the persistent terminal.
- **A private network** between your devices and the server, such as Tailscale, WireGuard or a LAN.
  See [Security](#security).
- Optional:
  - `xvfb`, `x11vnc`, `novnc`, `websockify` and Google Chrome, for the watchable browser
    (Chrome also provides the CDP endpoint a Playwright MCP server can attach to);
  - the `code` command, for the VS Code tab (off by default: set `[vscode] enabled = true`, which accepts Microsoft's VS Code Server licence terms);
  - Python 3.12 and [`uv`](https://docs.astral.sh/uv/), for the API fallback
    (`server/fallback/install.sh`);
  - Xcode 26 or newer, for the iOS app.

## Quick start

```bash
git clone <this repository> ~/projects/claude-console
cd ~/projects/claude-console

cp config.default.ini config.ini
$EDITOR config.ini            # set [server] host to your private IP (Tailscale/LAN), never 0.0.0.0

npm install --workspaces --include-workspace-root
npm run build                 # web (vite) + server (tsc)

deploy/install.sh             # renders and installs the systemd --user units, starts the app
```

If npm blocks the native modules' install scripts, approve and rebuild them:
`npm approve-scripts <pkg> && npm rebuild <pkg>` (for `node-pty`, `argon2`, `better-sqlite3`,
`esbuild`).

The first start prints a generated login password **once**:

```bash
journalctl --user -u claude-console | grep -A2 'First-run login password'
```

Then open `http://<your-private-ip>:8877`. Change the password from the Settings page, or with
`node server/dist/set-password.js '<new password>'` followed by a service restart.

Updating later: `git pull && npm run build && systemctl --user restart claude-console`. Web-only
changes need no restart: static assets are resolved per request.

### Watchable browser (optional)

```bash
sudo apt-get install -y xvfb x11vnc novnc websockify   # the only step that needs root
deploy/enable-browser-stack.sh
```

It prints the `novnc_url` line to add to `config.ini`, and then the Browser tab goes live.

## Configuration

`config.default.ini` is committed and documents every setting with its default. Copy it to
`config.ini` (gitignored) and change only what you need; `config.ini` wins over
`config.default.ini`, and a few legacy environment variables win over both (`CONSOLE_HOST`,
`CONSOLE_PORT`, `CLAUDE_BIN`, `NOVNC_URL`, `DESKTOP_NOVNC_URL`, `WEB_DIST`).

**A blank value does not turn a setting off.** An empty value in `config.ini` falls through to the
default in `config.default.ini`. To opt out of a default (for example the extra file roots, the
private folders, or a chat default), write the literal string `none`.

The sections you are most likely to touch:

| Section | What it controls |
|---|---|
| `[server]` | Bind address and port, an optional localhost listener (needed for VS Code over plain HTTP), the restart drain time. |
| `[paths]` | The `claude` binary, the uploads folder, and extra roots the file panel may read (`/tmp` by default). |
| `[chat]` | Defaults for new chats: model, permission mode (`bypassPermissions` out of the box) and effort. |
| `[briefing]`, `[news]` | When the briefing and the news collector run, the starting topics, the timezone (blank = the server's own) and where daily news files go. |
| `[fallback]` | The pay-per-token API fallback. It runs only when you click it, and only once its key and venv are set up. |
| `[vnc]`, `[vscode]`, `[mcp]`, `[privacy]`, `[maintenance]` | The noVNC pages, the Code tab, MCP servers `/api/ai` may attach, work-mode hidden folders, monthly housekeeping. |

After changing `[server]` or anything in `deploy/`, re-run `deploy/install.sh` and restart the
service.

### Where secrets go

**Secrets never go in `config.ini`.** They live in `~/.config/claude-console/env` (mode `0600`), one
`KEY=value` per line, loaded into the server's environment at boot. The Settings page edits this
file and never shows full values back.

| Key | Purpose |
|---|---|
| `APP_PASSWORD_HASH` | argon2 hash of the login password (managed by the app). |
| `FIRECRAWL_API_KEY` | Optional, for a Firecrawl MCP server. |
| `CONSOLE_FALLBACK_API_KEY` | Optional, your Anthropic API key for the "continue with API" fallback. |
| `CALENDAR_ICS_URLS` | Optional, secret ICS calendar addresses for the briefing (comma-separated). |

Other state lives beside it: `console.db` (the SQLite event store), `web-sessions.json` (login
tokens) and `stream-dump.jsonl` (a raw event log).

## Security

**Read this before you deploy.** This app is a remote control for a shell on your machine.

- **It runs Claude Code with `bypassPermissions` by default.** New chats run every tool (file
  edits, shell commands, network access) without asking. That is the point of a personal console
  on a machine you own, and it means anyone who can log in can do anything your user can. To be
  asked before each tool runs, set `[chat] default_permission_mode = default`.
- **It also gives a full terminal and file access** to whoever is logged in: a PTY as your user, a
  file panel that can read and write under `$HOME` (plus the extra roots you configure), and editors
  for your Claude Code configuration.
- **Expose it only on a private network**, such as Tailscale, WireGuard or another VPN, or a trusted
  LAN. Bind `[server] host` to that private address. **Never** bind it to `0.0.0.0` or a public
  interface, and never put it on the open internet or behind a plain port-forward.
- **The password is a lock on the door, not a perimeter.** Login is a single argon2-hashed password
  with an httpOnly cookie and rate limiting. There is one user, no per-user isolation and no token
  revocation. Use a long, unique password.
- **The VNC streams have no password of their own.** VNC listens on localhost and only the noVNC
  bridge binds your private address; treat it like the console itself. The full-desktop beta gives
  complete control of the machine's real desktop.
- **Do not put your Anthropic API key in the env file as `ANTHROPIC_API_KEY`.** That file is loaded
  into the server's environment and every Claude Code chat inherits it, which silently switches the
  CLI from your subscription to pay-per-token API billing. The API fallback reads its key from
  `CONSOLE_FALLBACK_API_KEY` instead and removes it from the environment at startup.
- MCP servers listed under `[mcp]` can do whatever their tools allow; only add servers you trust as
  much as the machine itself.

## Your Claude plan and Anthropic's terms

Control Cabin follows Anthropic's [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
rules, and you need to as well:

- **You sign in to Claude Code yourself.** Each person installs the official, unmodified Claude Code
  CLI and signs in through Anthropic's own flow (`claude`, then `/login`), with their own
  subscription or their own API key. Control Cabin has no "sign in with Claude" of its own. It
  never collects, stores or relays Claude credentials, and it refuses to serve the CLI's credentials
  file.
- **One instance, one person.** Do not let other people use your instance on your plan: Anthropic
  does not permit routing other users' requests through Free, Pro, Max or Ultra plan credentials.
  If several people want it, each runs their own instance with their own login. For team or
  product use, use API keys under Anthropic's Commercial Terms.
- **Ordinary, individual use.** Anthropic's plan limits assume ordinary, individual use of Claude
  Code and the Agent SDK. The scheduled news and briefing runs are off until you turn them on.
- **No reselling.** Do not charge others for Claude usage through this app.

Anthropic may enforce its terms without notice. If you are unsure whether your use is allowed, ask
Anthropic, not this project.

## Project layout

```
server/   Fastify 5 + ws + node-pty + the Claude Agent SDK   (TypeScript, ESM)
web/      Vite + React 19 + Tailwind 4 + xterm.js           (built to web/dist, served by the server)
ios/      SwiftUI client for iPhone and iPad
deploy/   systemd user units, templates and the installer
docs/     DEVELOPMENT.md (architecture, contracts, pitfalls) and design notes
```

Contributors: read [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) and [`CLAUDE.md`](CLAUDE.md) before
changing anything non-trivial. Offline tests, after `npm install`: `node --test tests/*.cjs`. The
scripts in `server/test/` drive a running server and spend real model usage.

## Disclaimer

This is an unofficial community project. It is **not affiliated with, endorsed by, or supported by
Anthropic**, and it is not Anthropic's Claude Console. "Claude" and "Claude Code" are trademarks of
Anthropic, PBC, used here only in plain text to say what this software runs; the robot artwork is
original and is not an Anthropic logo. Your use of Claude Code through this app is subject to Anthropic's
terms, and it consumes your own Claude subscription or API credits.

## License

[MIT](LICENSE). Third-party code shipped in this repository is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
