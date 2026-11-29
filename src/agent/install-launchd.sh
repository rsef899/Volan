#!/bin/zsh
# Installs the launchd job for THIS checkout (no personal paths are committed).
#   ./src/agent/install-launchd.sh          install + start
#   ./src/agent/install-launchd.sh remove   stop + uninstall
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
DEST="$HOME/Library/LaunchAgents/com.volan.searches.plist"

launchctl unload "$DEST" 2>/dev/null || true
if [ "$1" = "remove" ]; then rm -f "$DEST"; echo "Removed."; exit 0; fi

chmod +x "$HERE/run-once.sh"
sed "s#__PROJECT_DIR__#$ROOT#g" "$HERE/com.volan.searches.plist" > "$DEST"
launchctl load "$DEST"
echo "Installed. Logs: /tmp/volan.log"
