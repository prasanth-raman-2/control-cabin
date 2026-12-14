#!/usr/bin/env bash
# Install (or refresh) the Control Cabin systemd --user units.
#
# Idempotent: re-run it after editing config.ini or any unit template — files
# that would not change are left alone. Needs no root.
set -euo pipefail

# shellcheck source=lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_config_ini

HOST="$(cfg server host 127.0.0.1)"
PORT="$(cfg server port 8877)"

echo "Control Cabin installer"
echo "  app dir : $APP_DIR"
echo "  bind    : $HOST:$PORT   (from config.ini)"
echo "  units   : $UNIT_DIR"
echo

mkdir -p "$UNIT_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
CHANGED=0

# install_unit <source-file> <installed-name>
install_unit() {
  local src="$1" name="$2" dest="$UNIT_DIR/$2"
  if [ -f "$dest" ] && cmp -s "$src" "$dest"; then
    echo "  = $name"
  else
    install -m 644 "$src" "$dest"
    echo "  + $name"
    CHANGED=1
  fi
}

echo "Units:"

# Templated units — @HOST@ / @PORT@ / @APPDIR@ come from config.ini and this checkout.
for template in "$DEPLOY_DIR"/*.service.template; do
  [ -e "$template" ] || continue
  name="$(basename "$template" .template)"
  sed -e "s|@HOST@|$HOST|g" -e "s|@PORT@|$PORT|g" -e "s|@APPDIR@|$APP_DIR|g" "$template" >"$TMP_DIR/$name"
  install_unit "$TMP_DIR/$name" "$name"
done

# Plain units — nothing machine-specific in them.
for name in xvfb.service x11vnc.service desktop-vnc.service; do
  if [ -f "$DEPLOY_DIR/$name" ]; then install_unit "$DEPLOY_DIR/$name" "$name"; fi
done

# The headful Chrome (CDP on 127.0.0.1:9222) is part of the optional browser stack: it
# needs xvfb.service, and an open CDP port lets any local process drive that browser.
# Install it only with --with-browser or when the stack is already set up.
WITH_BROWSER=false
for arg in "$@"; do [ "$arg" = "--with-browser" ] && WITH_BROWSER=true; done
if [ "$WITH_BROWSER" = true ] || [ -f "$HOME/.config/systemd/user/xvfb.service" ]; then
  install_unit "$DEPLOY_DIR/claude-chrome-headful.service" claude-chrome.service
  ENABLE="claude-console.service claude-chrome.service"
else
  ENABLE="claude-console.service"
fi

echo
systemctl --user daemon-reload
systemctl --user enable $ENABLE >/dev/null
echo "Enabled: $ENABLE"

# Keep user units alive when nobody is logged in (best effort — may need admin rights).
if ! loginctl show-user "$USER" --property=Linger 2>/dev/null | grep -q 'Linger=yes'; then
  loginctl enable-linger "$USER" 2>/dev/null ||
    echo "NOTE: could not enable linger — run 'sudo loginctl enable-linger $USER' so the units survive logout."
fi

echo
if [ ! -f "$APP_DIR/server/dist/index.js" ]; then
  echo "Next: build the app, then start it"
  echo "  cd $APP_DIR && npm install --workspaces --include-workspace-root && npm run build"
  echo "  systemctl --user start claude-console"
elif systemctl --user is-active --quiet claude-console.service; then
  if [ "$CHANGED" = "1" ]; then
    echo "Next: apply the new unit files"
    echo "  systemctl --user restart claude-console"
  else
    echo "claude-console is already running — nothing to do."
  fi
else
  systemctl --user start claude-console.service
  echo "Started claude-console."
fi

cat <<EOF

First-run login password (printed once, stored only as an argon2 hash):
  journalctl --user -u claude-console | grep -A2 'First-run login password'
Change it later:  node $APP_DIR/server/dist/set-password.js '<new password>'

Open the console at:  http://$HOST:$PORT
Logs:                 journalctl --user -u claude-console -f
Watchable browser:    $DEPLOY_DIR/enable-browser-stack.sh  (after installing xvfb/x11vnc/novnc/websockify)
EOF
