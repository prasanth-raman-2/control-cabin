# Control Cabin

Self-hosted web UI for Claude Code on a remote server. Chat (Agent SDK) + persistent terminal (tmux) + file preview panel + config/settings editors, all backed by SQLite.

**Read `docs/DEVELOPMENT.md` before changing anything non-trivial.** It has the architecture, every API/WS contract, the DB schema, and the pitfalls that cost us hours.

## The two copies rule
- **Authoring copy** (edit here): this checkout, on your workstation. No `node_modules`.
- **Running copy** (build + run): the same repo on the server, at `$CONSOLE_APP_DIR` (default `~/projects/claude-console`).
- `node_modules` exists ONLY on the server — every install/build/typecheck runs there over SSH. Use the `/deploy` skill.
- Deployment specifics (real hostnames, users, SSH aliases, ports) belong in the operator's own notes, never in this repo. Placeholders below: `$CONSOLE_HOST` (server address), `$CONSOLE_APP_DIR` (repo path on the server).

## Golden commands
```bash
# full deploy (or just run the /deploy skill)
# absolute source path, never `./` — with --delete a stray cd wipes server/src + web/src there
rsync -a --delete --exclude node_modules --exclude dist --exclude config.ini \
  "$CONSOLE_REPO/" "$CONSOLE_HOST:$CONSOLE_APP_DIR/"
ssh "$CONSOLE_HOST" 'export PATH=$HOME/.local/bin:$PATH && cd '"$CONSOLE_APP_DIR"' \
  && (cd server && npx tsc -p tsconfig.json) && (cd web && npx tsc -b --force && npx vite build) \
  && systemctl --user restart claude-console'
```
- Frontend-only changes do NOT need a service restart (static files are served dynamically).
- Never sync `config.ini` — it is the server's own machine-specific settings file (gitignored).
- Bind address, port, noVNC URLs and paths all come from `config.ini`; `deploy/install.sh` renders the systemd units from it.

## Hard-won rules (do not relearn these)
- The SDK emits one `assistant` event **per content block**, all sharing one message id — never key UI items by in-event index (see `blockSeen` in `web/src/store.ts`).
- Streaming-input SDK sessions emit **nothing** until the first user message; an idle chat with no session id is normal.
- The Agent SDK's **vendored CLI is older than the installed one** — its model list and slash commands go stale. Chats pass `pathToClaudeCodeExecutable: config.claudeBin` so they track the real `claude`.
- `spawn node ENOENT` = the cwd doesn't exist. Session-limit hits look like silent stalls (watchdog posts `chat.stalled` after 3 min).
- Never hand-edit `~/.claude.json` (the CLI rewrites it); user-scope MCP changes go through `claude mcp` CLI.
- MCP servers are registered with **absolute bin paths** (`~/.local/bin/playwright-mcp`, `~/.local/bin/firecrawl-mcp`), never `npx` (registry re-resolution can hang session init).
- Recoverable chat-process deaths auto-revive (`RECOVERABLE` regex in `server/src/chat/engine.ts`); show soft notices, never red errors, for lifecycle events.
- Subagent events carry `parent_tool_use_id` — they must never touch the top-level live stream.
- Transcripts under `~/.claude/projects/**` are READ-ONLY; parse defensively.
- **The CLI deletes transcripts after `cleanupPeriodDays` (30 by default)** — a stored session id is not a promise. The event store is the history of record: a chat resumed from Projects/search imports its transcript once (`POST /api/chats/:id/import`), and a stale resume restarts fresh with the stored conversation as a one-shot preamble and re-delivers the unanswered message (`chat/history.ts`, `restoreContext`). To keep transcripts longer, raise `cleanupPeriodDays` in the server's `~/.claude/settings.json` (e.g. `3650`).
- The permanent claude TUI lives in tmux session `claude-main`; web Terminal "★ claude" tab only attaches/detaches viewers.
- Never store an Anthropic key as `ANTHROPIC_API_KEY` in the env file: it is loaded into `process.env`, every Claude Code chat inherits that, and the CLI would silently switch from the subscription to API billing. The API fallback's key is `CONSOLE_FALLBACK_API_KEY`, read per call by `chat/fallback.ts` and deleted from `process.env` at startup.
- Secrets stay in `~/.config/claude-console/env` (mode 600). `config.ini` is settings only — never put a key or hash in it.
- **Branches never touch their source** (`chat/fork.ts`): a branch is a new chat; until its first `chat.started` it must fork the source again on every respawn, never resume it plainly. `resumeSessionAt` only travels with `forkSession`.
- **Effort is passed as a CLI flag** (`--effort`, via the SDK's `extraArgs`) and changing it respawns the session with `resume`, never mid-turn. Where the SDK supports it, `ChatSession.applyEffort` uses SDK 0.3's `applyFlagSettings({effortLevel})` to change effort in place, with no respawn (sparing background tasks); the respawn is the fallback.
- **The Agent SDK is pinned to the installed CLI's version** (0.3.339 ↔ Claude Code 2.1.339). Bump both together. `delegate` is no longer a permission mode; `auto` is.
- **`total_cost_usd` on a result is a running total**, not the turn's cost: add `cost_delta_usd` (stamped by the engine), never the total.
- The file APIs are jailed to `config.fileRoots` (`$HOME` + `[paths] extra_file_roots`, `/tmp` by default). `safePath()` resolves symlinks BEFORE the containment check — keep that order or a link in `/tmp` becomes an escape hatch.
- A blank value in `config.ini` does NOT opt out of a default — it falls through to `config.default.ini`. The opt-out is the literal string `none`.
- New chats default to **claude-opus-5-5 / bypassPermissions / high effort** (`[chat] default_*`). Anything that starts a chat must pass all three explicitly, where `''` means "defer to settings.json" and a missing key means "take the config default".
- The morning is a **two-stage pipeline**: the news collector (`server/src/news.ts`, `[news] hour`, one web-search call per topic lane) writes `<[news] dir>/YYYY-MM-DD.md` + `.json`; the briefing (`briefing.ts`) waits for it and *curates* from the JSON — it must never go back to gathering fifty items in one call. Prefs shared by both live in `briefprefs.ts`; `briefing_notes` (standing instructions) are the user's steering channel and must be read by every briefing prompt. `avoidTopics` is enforced on the output too (`touchesAvoided`) but has no UI — do not add one back without asking.

## Style
TypeScript strict everywhere. Frontend: React 19 + Tailwind v4 semantic tokens ONLY (`bg-background`, `text-muted-foreground`, …; no raw colors), shadcn components in `web/src/components/ui/`, Phosphor icons (no emoji in UI), Fraunces serif for headings. Backend: Fastify 5 ESM, `.js` import suffixes, `execFile` arrays (never shell strings). Theme = `data-theme`/`data-palette` on `<html>` (see `lib/appearance.ts`); never `dark:` variants, never colour literals.
