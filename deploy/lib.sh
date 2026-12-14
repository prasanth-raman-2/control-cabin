#!/usr/bin/env bash
# Shared helpers for the deploy scripts. Source it, don't run it.

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
UNIT_DIR="$HOME/.config/systemd/user"
CONFIG_INI="$APP_DIR/config.ini"
CONFIG_DEFAULT_INI="$APP_DIR/config.default.ini"

# cfg <section> <key> [fallback] — config.ini wins, then config.default.ini.
cfg() {
  local section="$1" key="$2" fallback="${3-}" file value
  for file in "$CONFIG_INI" "$CONFIG_DEFAULT_INI"; do
    [ -f "$file" ] || continue
    value="$(
      awk -v sec="$section" -v key="$key" '
        /^[ \t]*[;#]/ { next }
        /^[ \t]*\[/ {
          s = $0
          sub(/^[ \t]*\[/, "", s); sub(/\].*$/, "", s)
          gsub(/^[ \t]+|[ \t]+$/, "", s)
          cur = s; next
        }
        {
          i = index($0, "=")
          if (i == 0) next
          k = substr($0, 1, i - 1); v = substr($0, i + 1)
          gsub(/^[ \t]+|[ \t]+$/, "", k)
          gsub(/^[ \t]+|[ \t]+$/, "", v)
          if (cur == sec && k == key && v != "") { print v; exit }
        }
      ' "$file"
    )"
    if [ -n "$value" ]; then
      printf '%s\n' "$value"
      return 0
    fi
  done
  printf '%s\n' "$fallback"
}

require_config_ini() {
  if [ ! -f "$CONFIG_INI" ]; then
    echo "No config.ini found. Create one first:" >&2
    echo "  cp $CONFIG_DEFAULT_INI $CONFIG_INI" >&2
    echo "  \$EDITOR $CONFIG_INI   # set [server] host to your private/tailnet IP" >&2
    return 1
  fi
}
