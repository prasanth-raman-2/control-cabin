#!/usr/bin/env bash
# Run AFTER: sudo apt-get install -y xvfb x11vnc novnc websockify
# Upgrades Claude's browser from headless to watchable (Xvfb + noVNC) with the
# same CDP endpoint, so the Playwright MCP config does not change.
set -euo pipefail

# shellcheck source=lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_config_ini

for bin in Xvfb x11vnc websockify; do
  command -v "$bin" >/dev/null || { echo "missing $bin — run the apt install first"; exit 1; }
done
[ -d /usr/share/novnc ] || { echo "missing /usr/share/novnc — install the novnc package"; exit 1; }

HOST="$(cfg server host 127.0.0.1)"
PORT="$(cfg server port 8877)"
NOVNC_URL="$(cfg vnc novnc_url)"

# (Re)render and install every unit with the current config.ini values.
"$DEPLOY_DIR/install.sh"

systemctl --user enable --now xvfb.service x11vnc.service novnc.service
systemctl --user restart claude-chrome.service

if [ -z "$NOVNC_URL" ]; then
  cat <<EOF

The Browser tab needs the noVNC URL. Add it to config.ini under [vnc]:

  novnc_url = http://$HOST:6080/vnc.html?autoconnect=1&resize=scale

then: systemctl --user restart claude-console
EOF
else
  systemctl --user restart claude-console.service
fi

sleep 3
systemctl --user --no-pager --plain list-units 'claude-*' 'xvfb*' 'x11vnc*' 'novnc*' | sed -n '1,8p'
curl -s http://127.0.0.1:9222/json/version | head -c 120; echo
echo "noVNC is serving on http://$HOST:6080 — the console at http://$HOST:$PORT embeds it in the Browser tab."
