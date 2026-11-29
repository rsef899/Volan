# Agent Runbook: Facebook Marketplace Searches

Goal: run the saved Marketplace searches every 4 hours and post new matching
listings to Discord. Follow these steps in order. Do not ask the user questions
unless a step below says to stop.

Project root: `<project dir>`
Platform: macOS, zsh.

## How it works

- `searches.json` is a JSON array of searches (query, location, price, year,
  odometer, keyword filters).
- `src/agent/run-searches.ts` runs every search once with `--once`, filters the
  results, and posts only NEW matches to Discord. Posted listing IDs are stored
  in `data/seen.json`.
- `src/agent/run-once.sh` loads `.env` and runs the script once.
- A launchd job (`src/agent/com.volan.searches.plist`) runs
  `run-once.sh` every 14400 seconds (4 hours). A missed run (Mac asleep) runs
  once on wake.
- Logs: `/tmp/volan.log`

## Prerequisites (check, fix automatically where possible)

1. Dependencies: if `node_modules/` is missing, run `npm install` in `src/`.
2. `.env` must exist in the project root with a real `DISCORD_WEBHOOK_URL`
   (copy `.env.example`). If `.env` is missing or still contains
   `REPLACE_ME`, STOP and tell the user to create a new Discord webhook and
   add it to `.env`. Never print the webhook URL.
3. The user must be logged in to Facebook in Chrome (profile in
   `CHROME_PROFILE`, default `Default`). If a run fails with
   `No c_user cookie found`, STOP and tell the user to log in to Facebook in
   Chrome, then rerun.

## Start (install the job)

```zsh
cd <project dir>
chmod +x src/agent/run-once.sh
cp src/agent/com.volan.searches.plist ~/Library/LaunchAgents/
launchctl unload ~/Library/LaunchAgents/com.volan.searches.plist 2>/dev/null
launchctl load ~/Library/LaunchAgents/com.volan.searches.plist
```

The job runs immediately (`RunAtLoad`), then every 4 hours.

## Verify

Wait about 3 minutes, then:

```zsh
tail -n 30 /tmp/volan.log
launchctl list | grep facebook-marketplace
```

Success looks like, per search: `[<name>] 24 found, N new matches`.

| Log shows | Meaning / action |
|---|---|
| `No c_user cookie found` | Facebook not logged in in Chrome. Stop and tell the user. |
| `DISCORD_WEBHOOK_URL is not set` | `.env` missing or empty. Stop and tell the user. |
| `Discord returned 404` / `401` | Webhook deleted or invalid. Stop and tell the user. |
| `0 found` on every search twice in a row | Facebook session or query problem. Run `npm run build` in `src/`, rerun once with `./src/agent/run-once.sh`, and if still 0, tell the user. |
| `failed:` for a single search | Check that search's entry in `searches.json`. |

## Change settings

- Interval: edit `StartInterval` (seconds) in the plist, copy it to
  `~/Library/LaunchAgents/`, then unload and load it again.
  4 hours = 14400. (`run_config.json` only applies to `npm --prefix src run schedule`.)
- Searches: edit `searches.json`. Each `name` must be unique.
- Reset what has been posted: delete `data/seen.json`. The next run reposts
  all current matches.

### Search fields

| Field | Meaning |
|---|---|
| `name` | Unique ID, also used to track posted listings |
| `query`, `latitude`, `longitude`, `radiusKm` | Search text and area |
| `minPrice`, `maxPrice`, `limit` | Price range (dollars), max results |
| `minYear`, `maxYear` | Year parsed from title or description |
| `maxOdometerKm` | Odometer parsed from text ("145kms" = 145,000) |
| `includeUnknownOdometer`, `includeUnknownYear` | Keep listings where the value can't be found (default: drop) |
| `excludeKeywords` | Drop listings containing any of these words |
| `requireKeywords` | Keep only listings containing at least one of these words |

## Manual one-off run

```zsh
cd <project dir> && ./src/agent/run-once.sh
```

## Stop

```zsh
launchctl unload ~/Library/LaunchAgents/com.volan.searches.plist
```

## Notes

- A sleeping Mac runs nothing. Locking the screen does not sleep the Mac.
- Rebuild with `npm --prefix src run build` after changing anything in `src/mcp`. The
  scheduled script runs from `src/agent/` via `tsx` and does not need a build.
- Do not commit `.env` or `data/`.
