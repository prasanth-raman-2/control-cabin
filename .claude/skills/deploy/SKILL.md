---
name: deploy
description: Build and deploy Control Cabin to the server. Use after ANY code change, or when the user says deploy/ship/push to server/restart the app.
---

The authoring copy has no `node_modules`. All installs and builds run on the server over SSH.

Placeholders — ask the user once, then reuse: `$CONSOLE_HOST` (ssh target for the server),
`$CONSOLE_APP_DIR` (repo path there, usually `~/projects/claude-console`).

## Steps

1. Sync source (never sync node_modules/dist, and never the server's `config.ini`).
   **Give the source as an absolute path, never `./`** — with `--delete`, one stray `cd`
   syncs a subdirectory over the repo root and wipes `server/src` and `web/src` on the
   server (recoverable by re-running this correctly, but the service then runs on stale
   `dist` until you do):
```bash
rsync -a --delete --exclude node_modules --exclude dist --exclude config.ini \
  "$CONSOLE_REPO/" "$CONSOLE_HOST:$CONSOLE_APP_DIR/"     # $CONSOLE_REPO = this checkout
```

2. If `package.json` changed, install on the server first:
```bash
ssh "$CONSOLE_HOST" 'export PATH=$HOME/.local/bin:$PATH && cd '"$CONSOLE_APP_DIR"' && npm install --workspaces --include-workspace-root'
# native modules blocked by npm allow-scripts? → npm approve-scripts <pkg> && npm rebuild <pkg>
```

3. Build (typecheck is part of it — fix errors before proceeding):
```bash
ssh "$CONSOLE_HOST" 'export PATH=$HOME/.local/bin:$PATH && cd '"$CONSOLE_APP_DIR"' \
  && (cd server && npx tsc -p tsconfig.json) && echo SERVER_OK \
  && (cd web && npx tsc -b --force && npx vite build) && echo WEB_OK'
```

4. Restart ONLY if server/ changed (web-only deploys are picked up live):
```bash
ssh "$CONSOLE_HOST" 'systemctl --user restart claude-console && sleep 2 && systemctl --user is-active claude-console'
```
Restart is safe: chats auto-revive server-side and the client replays from SQLite.

5. Verify: `curl -s -o /dev/null -w "%{http_code}" http://$CONSOLE_HOST:8877/` → 200 (port comes
   from the server's `config.ini`). For UI changes, tell the user to hard-reload once (Cmd+Shift+R).

## Beware
- Piping tsc through `head` etc. eats its exit code — check for error text, not just exit 0.
- `%h` etc. belong in systemd units, not shell. Live units are in `~/.config/systemd/user/` on the
  server; `deploy/` holds the sources and templates.
- After changing anything in `deploy/` or `config.ini`, re-run `deploy/install.sh` on the server —
  it re-renders the templates (`@HOST@`, `@APPDIR@`), reloads systemd, and only rewrites units that
  actually changed. Then restart the affected unit.
