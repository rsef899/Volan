#!/bin/zsh
# Installs the launchd job for THIS checkout (no personal paths are committed).
#   ./install-launchd.sh          install + start
#   ./install-launchd.sh remove   stop + uninstall
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE"
DEST="$HOME/Library/LaunchAgents/com.volan.searches.plist"

launchctl unload "$DEST" 2>/dev/null || true
if [ "$1" = "remove" ]; then rm -f "$DEST"; echo "Removed."; exit 0; fi

chmod +x "$ROOT/run-once.sh"
sed "s#__PROJECT_DIR__#$ROOT#g" "$ROOT/src/agent/com.volan.searches.plist" > "$DEST"
launchctl load "$DEST"
echo "Installed. Logs: /tmp/volan.log"
