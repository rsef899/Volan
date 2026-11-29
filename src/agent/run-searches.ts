#!/usr/bin/env tsx

/**
 * Periodic search runner.
 *
 * Reads searches.json (an array of search definitions), runs each one against
 * Facebook Marketplace, filters the results, and posts NEW matches to Discord.
 * Already-posted listings are remembered in data/seen.json.
 *
 * Usage:
 *   DISCORD_WEBHOOK_URL=... npm run schedule              # loop, every 5 hours
 *   DISCORD_WEBHOOK_URL=... npm run schedule -- --every 3 # loop, every 3 hours
 *   DISCORD_WEBHOOK_URL=... npm run schedule -- --once    # run once and exit
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FacebookClient } from "../mcp/src/facebook/client.js";
import type { MarketplaceListing } from "../mcp/src/facebook/types.js";

interface SearchDef {
  name: string;
  query: string;
  latitude: number;
  longitude: number;
  radiusKm?: number;
  minPrice?: number;
  maxPrice?: number;
  category?: string;
  limit?: number;
  minYear?: number;
  maxYear?: number;
  maxOdometerKm?: number;
  includeUnknownOdometer?: boolean;
  includeUnknownYear?: boolean;
  excludeKeywords?: string[];
  requireKeywords?: string[];
}

// This file lives in <root>/src/agent; user-facing files (.env, searches.json,
// run_config.json, data/) are in <root>.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
try {
  process.loadEnvFile(path.join(ROOT, ".env"));
} catch {
  // .env missing or env already provided
}

// Quitting (Ctrl+C, closing the terminal, kill) stops everything.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, shutting down.`);
    process.kill(process.pid, "SIGKILL"); // hard stop, nothing waits on in-flight requests
  });
}
const SEARCHES_FILE = path.join(ROOT, "searches.json");
const SEEN_FILE = path.join(ROOT, "data", "seen.json");

const args = process.argv.slice(2);
const once = args.includes("--once");
const CONFIG_FILE = path.join(ROOT, "run_config.json");

function loadConfig(): { retryIntervalMinutes: number } {
  let cfg: Partial<{ retryIntervalMinutes: number }> = {};
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    // fall back to defaults
  }
  return { retryIntervalMinutes: cfg.retryIntervalMinutes ?? 300 };
}

// Interval comes from run_config.json; --every <hours> overrides it.
const everyIdx = args.indexOf("--every");
const intervalMinutes =
  everyIdx >= 0
    ? Number(args[everyIdx + 1]) * 60
    : loadConfig().retryIntervalMinutes;
if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
  throw new Error("Interval must be a positive number of minutes");
}

const client = new FacebookClient({
  maxRequestsPerMinute: 30,
  chromeProfile: process.env.CHROME_PROFILE ?? "Default",
});

// ---------- helpers ----------

function loadSearches(): SearchDef[] {
  const data = JSON.parse(fs.readFileSync(SEARCHES_FILE, "utf8"));
  if (!Array.isArray(data)) throw new Error("searches.json must be an array");
  return data;
}

function loadSeen(): Record<string, string[]> {
  try {
    return JSON.parse(fs.readFileSync(SEEN_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveSeen(seen: Record<string, string[]>) {
  fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true });
  fs.writeFileSync(SEEN_FILE, JSON.stringify(seen, null, 1));
}

function parseYear(text: string): number | null {
  const m = text.match(/\b(19[89]\d|20[0-3]\d)\b/);
  return m ? Number(m[1]) : null;
}

/** Returns the largest odometer reading found (km), or null if none. */
function parseOdometerKm(text: string): number | null {
  const values: number[] = [];

  // "110,000 km", "145kms", "195xxxKMS", "160,xxx km"
  const re = /(\d[\d,.]*)\s*(xxx)?\s*(?:kms?|kilomet(?:er|re)s?)\b/gi;
  for (const m of text.matchAll(re)) {
    let n = Number(m[1].replace(/[,.]/g, ""));
    if (!Number.isFinite(n)) continue;
    if (m[2]) n *= 1000; // 195xxx
    else if (n < 1000) n *= 1000; // "145kms" means 145,000
    values.push(n);
  }

  // "odometer: 123456", "milage- 145000"
  const re2 = /(?:odo(?:meter)?|mileage|milage|kms?)\s*[:\-–=]?\s*(\d[\d,]*)/gi;
  for (const m of text.matchAll(re2)) {
    let n = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    if (n < 1000) n *= 1000;
    if (n >= 1000) values.push(n);
  }

  // "294k" (only if nothing else matched)
  if (values.length === 0) {
    for (const m of text.matchAll(/\b(\d{2,3})k\b(?!\w)/gi)) {
      values.push(Number(m[1]) * 1000);
    }
  }

  return values.length ? Math.max(...values) : null;
}

function passes(
  s: SearchDef,
  l: MarketplaceListing
): { ok: boolean; reason?: string; year: number | null; km: number | null } {
  const text = `${l.title}\n${l.description ?? ""}`;
  const lower = text.toLowerCase();
  const year = parseYear(l.title) ?? parseYear(text);
  const km = parseOdometerKm(text);

  for (const k of s.excludeKeywords ?? []) {
    if (lower.includes(k.toLowerCase())) {
      return { ok: false, reason: `excluded keyword "${k}"`, year, km };
    }
  }
  if (s.requireKeywords?.length) {
    if (!s.requireKeywords.some((k) => lower.includes(k.toLowerCase()))) {
      return { ok: false, reason: "missing required keyword", year, km };
    }
  }
  if (s.minYear !== undefined || s.maxYear !== undefined) {
    if (year === null) {
      if (!s.includeUnknownYear) return { ok: false, reason: "unknown year", year, km };
    } else {
      if (s.minYear !== undefined && year < s.minYear)
        return { ok: false, reason: `year ${year}`, year, km };
      if (s.maxYear !== undefined && year > s.maxYear)
        return { ok: false, reason: `year ${year}`, year, km };
    }
  }
  if (s.maxOdometerKm !== undefined) {
    if (km === null) {
      if (!s.includeUnknownOdometer)
        return { ok: false, reason: "unknown odometer", year, km };
    } else if (km > s.maxOdometerKm) {
      return { ok: false, reason: `odometer ${km}`, year, km };
    }
  }
  return { ok: true, year, km };
}

function getWebhookUrl(): string {
  const raw = process.env.DISCORD_WEBHOOK_URL;
  if (!raw) throw new Error("DISCORD_WEBHOOK_URL is not set");
  const u = new URL(raw);
  const hosts = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];
  if (u.protocol !== "https:" || !hosts.includes(u.hostname)) {
    throw new Error("DISCORD_WEBHOOK_URL must be an https Discord webhook URL");
  }
  return raw;
}

async function postToDiscord(
  searchName: string,
  items: Array<{ l: MarketplaceListing; year: number | null; km: number | null }>
) {
  const webhook = getWebhookUrl();
  const embeds = items.map(({ l, year, km }) => ({
    title: (l.title || "Listing").slice(0, 256),
    url: l.url,
    description: [
      l.price ? `**${l.price}**` : "",
      [year ? `Year ${year}` : "", km ? `~${km.toLocaleString()} km` : ""]
        .filter(Boolean)
        .join(" · "),
      l.location,
    ]
      .filter(Boolean)
      .join("\n"),
    image: l.imageUrl ? { url: l.imageUrl } : undefined,
    footer: { text: searchName },
  }));

  for (let i = 0; i < embeds.length; i += 10) {
    const res = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embeds: embeds.slice(i, i + 10) }),
    });
    if (!res.ok) throw new Error(`Discord returned ${res.status} ${res.statusText}`);
    if (i + 10 < embeds.length) await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---------- main ----------

let lastSearchAt = Date.now();
let currentStatus = "starting";

// Heartbeat: proves the script is alive, once per minute.
const heartbeat = setInterval(() => {
  const mins = Math.round((Date.now() - lastSearchAt) / 60000);
  console.log(
    `[heartbeat] alive - ${mins} min since last completed search (${currentStatus})`
  );
}, 60_000);
heartbeat.unref();

async function runOnce() {
  const stamp = new Date().toISOString();
  console.log(`\n[${stamp}] Running searches...`);
  const searches = loadSearches();
  const seen = loadSeen();

  console.log(`Loaded ${searches.length} searches, webhook OK.`);

  let idx = 0;
  for (const s of searches) {
    idx++;
    console.log(`[${s.name}] (${idx}/${searches.length}) searching "${s.query}"...`);
    currentStatus = `searching ${s.name} (${idx}/${searches.length})`;
    try {
      const result = await client.searchListings({
        query: s.query,
        latitude: s.latitude,
        longitude: s.longitude,
        radiusKm: s.radiusKm ?? 50,
        minPrice: s.minPrice,
        maxPrice: s.maxPrice,
        category: s.category,
        limit: s.limit ?? 24,
      });

      const already = new Set(seen[s.name] ?? []);
      const fresh: Array<{ l: MarketplaceListing; year: number | null; km: number | null }> = [];

      for (const l of result.listings) {
        if (already.has(l.id)) continue;
        const v = passes(s, l);
        if (v.ok) fresh.push({ l, year: v.year, km: v.km });
      }

      console.log(
        `[${s.name}] ${result.listings.length} found, ${fresh.length} new matches`
      );

      if (fresh.length) {
        console.log(`[${s.name}] posting ${fresh.length} listings to Discord...`);
        await postToDiscord(s.name, fresh);
        for (const { l } of fresh) already.add(l.id);
      }
      lastSearchAt = Date.now();
      // Remember every listing we evaluated so rejects aren't re-checked forever
      // only if they were posted; rejects are re-evaluated (cheap) in case the
      // seller edits the description.
      seen[s.name] = [...already];
      saveSeen(seen);
    } catch (err) {
      console.error(`[${s.name}] failed:`, err instanceof Error ? err.message : err);
      client.clearSession();
    }
  }
}

async function main() {
  getWebhookUrl(); // fail fast
  while (true) {
    try {
      await runOnce();
    } catch (e) {
      console.error("Run failed:", e);
    }
    if (once) return;

    // Re-read config each cycle so the interval can be changed live.
    const minutes =
      everyIdx >= 0 ? intervalMinutes : loadConfig().retryIntervalMinutes;
    console.log(`\nNext run in ${minutes} min. Press Ctrl+C to stop.`);
    currentStatus = `waiting for next run (${minutes} min interval)`;
    await new Promise((r) => setTimeout(r, minutes * 60 * 1000));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
