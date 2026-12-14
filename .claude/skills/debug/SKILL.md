---
name: debug
description: Debug Control Cabin issues — hanging chats, missing events, WS problems, service failures. Use when the user reports bugs, stalls, timeouts, or blank pages.
---

Work the evidence in this order; each has burned us before.
Placeholders: `$CONSOLE_HOST` (ssh target / app host), `$CONSOLE_APP_DIR` (repo path on the server).

## 1. Service health
```bash
ssh "$CONSOLE_HOST" 'systemctl --user is-active claude-console claude-chrome xvfb x11vnc novnc; \
  journalctl --user -u claude-console --since "15 min ago" --no-pager | grep -viE "\"res\"|\"req\"" | tail -20'
```
Chat stderr is captured — look for `[chat <id> stderr]` lines.

## 2. The event store is the truth
Every WS message is persisted. Inspect what actually happened:
```bash
ssh "$CONSOLE_HOST" 'export PATH=$HOME/.local/bin:$PATH && node -e "
const D=require(\"'"$CONSOLE_APP_DIR"'/node_modules/better-sqlite3\");
const db=new D(process.env.HOME+\"/.config/claude-console/console.db\",{readonly:true});
console.log(db.prepare(\"SELECT id,chat_id,type FROM events ORDER BY id DESC LIMIT 20\").all());"'
```
Raw stream dump (includes high-volume deltas the DB skips): `~/.config/claude-console/stream-dump.jsonl`.

## 3. Known failure signatures
| Symptom | Cause | Fix |
|---|---|---|
| Turn stalls, only `chat.started` in DB | Claude subscription/session limit, or MCP server hanging init | Wait for limit reset; check MCP registration uses absolute bins not npx |
| `spawn node ENOENT` | cwd doesn't exist | engine validates now; check the chat's cwd |
| `only prompt commands are supported in streaming mode` → exit 1 | interactive-only slash command | auto-revive handles it; expected |
| `No conversation found with session ID` | stale resume id | auto-revive falls back to fresh session |
| Blank page, no console errors | stale/truncated cached bundle | hard reload; asset must serve full bytes: `curl -s <asset> \| wc -c` vs file on disk |
| UI "reconnecting…" forever but curl works | frontend JS exception during init | read browser console; check /api/me vs authed flow |
| App unreachable, service active | wrong bind address | `[server] host` in `config.ini` must be an address the server actually has; re-run `deploy/install.sh` after changing it |
| Whole server unreachable | private-network/VPN drop or the host slept | check the host is awake and on the tailnet; user units auto-start when linger is enabled |
| noVNC blank / Browser tab empty | novnc units down, or `[vnc] novnc_url` unset | `systemctl --user status novnc`; set the URL in `config.ini`, restart claude-console |

## 4. Reproduce chat flows without the UI
`server/test/ws-smoke.mjs`, `ws-perm.mjs`, `ws-debug.mjs` (raw event capture), `ws-pty.mjs`,
`ws-browse.mjs` — run them on the server:
```bash
CONSOLE_URL=http://127.0.0.1:8877 node server/test/ws-debug.mjs '<app password>'
# CONSOLE_TEST_CWD=<dir> picks the chat's working directory (defaults to $HOME)
```
They burn real tokens — ask the user before repeated runs; permission tests must use MUTATING
commands (safe read-only bash is auto-approved and never hits canUseTool).

## 5. Live UI inspection
Claude-in-Chrome tools can drive the user's browser at `http://$CONSOLE_HOST:8877` (read console via
read_console_messages, network via read_network_requests). Login password: ask the user.
