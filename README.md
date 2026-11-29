# Volan

Searches Facebook Marketplace on a timer and posts new matches to Discord.
The Marketplace client is a separate repo, plugged in as a git submodule at `src/mcp`.

## Setup (once)
```
git clone --recurse-submodules git@github.com:rsef899/Volan.git
cd Volan
cp .env.example .env        # then put your Discord webhook in .env
npm --prefix src install
```
Also be logged in to Facebook in Chrome.

## Edit
- `searches.json` – what to search for
- `run_config.json` – `retryIntervalMinutes`, how often to re-run

## Run
```
npm --prefix src run schedule
```
Searches, posts new matches, waits, repeats. `Ctrl+C` stops it.

## Run in the background
```
./src/agent/install-launchd.sh          # start (every 4h, survives closing the terminal)
./src/agent/install-launchd.sh remove   # stop
```
Don't run both at once. Log: `/tmp/volan.log`

## Secrets
Everything private lives in `.env` (gitignored). `data/` is gitignored too.

## Swap or update the MCP
```
cd src/mcp && git pull          # update the fork
cd ../.. && git add src/mcp && git commit -m "bump mcp"
```
To use a different fork: `git submodule add <url> src/mcp` (it must export `FacebookClient` at `src/facebook/client.ts`).
