#!/bin/zsh
# Wrapper used by launchd: loads .env, then runs all searches once.
# caffeinate -i keeps the Mac from idle-sleeping until the run finishes.
cd "$(dirname "$0")/../.." || exit 1

if [ -f .env ]; then
  set -a
  source .env
  set +a
fi

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd src || exit 1
exec caffeinate -i ./node_modules/.bin/tsx agent/run-searches.ts --once
