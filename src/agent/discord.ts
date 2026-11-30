import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { MarketplaceListing } from "../mcp/src/facebook/types.js";
import { debug } from "../mcp/src/utils/debug-log.js";

export interface DiscordItem {
  l: MarketplaceListing;
  year: number | null;
  km: number | null;
}

export function getWebhookUrl(): string {
  const raw = process.env.DISCORD_WEBHOOK_URL;
  if (!raw) throw new Error("DISCORD_WEBHOOK_URL is not set");
  const u = new URL(raw);
  const hosts = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];
  if (u.protocol !== "https:" || !hosts.includes(u.hostname)) {
    throw new Error("DISCORD_WEBHOOK_URL must be an https Discord webhook URL");
  }
  return raw;
}

const THREADS_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "data",
  "threads.json",
);

function loadThreads(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(THREADS_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveThreads(t: Record<string, string>) {
  fs.mkdirSync(path.dirname(THREADS_FILE), { recursive: true });
  fs.writeFileSync(THREADS_FILE, JSON.stringify(t, null, 2));
}

/**
 * Posts listings into one thread per search. The thread is created on first
 * use (requires the webhook to belong to a Forum channel) and its id is cached
 * in data/threads.json. If the cached thread was deleted, a new one is made.
 */
export function getThreadId(searchName: string): string | undefined {
  return loadThreads()[searchName];
}

/** Optional second webhook (another channel) for run summaries. */
export function getNotiWebhookUrl(): string | null {
  const raw = process.env.DISCORD_NOTI_WEBHOOK_URL;
  if (!raw || raw.includes("REPLACE_ME")) return null;
  const u = new URL(raw);
  if (u.protocol !== "https:" || !u.hostname.endsWith("discord.com")) {
    throw new Error("DISCORD_NOTI_WEBHOOK_URL must be an https discord.com webhook URL");
  }
  return raw;
}

let guildIdCache: string | null | undefined;

/** Guild id of the listings webhook, needed to build thread links. */
async function getGuildId(): Promise<string | null> {
  if (guildIdCache !== undefined) return guildIdCache;
  try {
    const res = await fetch(getWebhookUrl());
    const j = (await res.json()) as { guild_id?: string };
    guildIdCache = j.guild_id ?? null;
  } catch {
    guildIdCache = null;
  }
  return guildIdCache;
}

export interface SearchSummary {
  name: string;
  found: number;
  newMatches: number;
  failed?: boolean;
  error?: string;
}

/**
 * Makes sure every search has a thread (so summary links always work).
 * Threads are normally created on first post; for searches that have never
 * had a match we post a small placeholder message to create one.
 */
export async function ensureThreads(names: string[]) {
  const threads = loadThreads();
  for (const name of names) {
    if (threads[name]) continue;
    try {
      const u = new URL(getWebhookUrl());
      u.searchParams.set("wait", "true");
      const res = await fetch(u, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thread_name: name.slice(0, 100),
          content: `Thread for \`${name}\` - new matches will appear here.`,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} ${await res.text().catch(() => "")}`);
      const msg = (await res.json()) as { channel_id?: string };
      if (msg.channel_id) {
        threads[name] = msg.channel_id;
        saveThreads(threads);
        debug.info("discord", "created thread", { name, threadId: msg.channel_id });
      }
    } catch (err) {
      debug.error("discord", "failed to create thread", err, { name });
    }
  }
}

/** Posts one concise run summary to the notification channel (if configured). */
export async function postSummary(summaries: SearchSummary[], sortLabel: string) {
  const webhook = getNotiWebhookUrl();
  if (!webhook) {
    console.log("Summary skipped: DISCORD_NOTI_WEBHOOK_URL is not set in .env");
    return;
  }
  const guildId = await getGuildId();
  const threads = loadThreads();

  const lines = summaries.map((s) => {
    const tid = threads[s.name];
    const label = guildId && tid ? `[${s.name}](https://discord.com/channels/${guildId}/${tid})` : s.name;
    return s.failed
      ? `⚠️ ${label} - failed${s.error ? `: ${s.error.slice(0, 120)}` : ""}`
      : `${label} - **${s.found}** found, **${s.newMatches}** new`;
  });
  const totalFound = summaries.reduce((a, s) => a + s.found, 0);
  const totalNew = summaries.reduce((a, s) => a + s.newMatches, 0);

  const res = await fetch(webhook, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      embeds: [
        {
          title: `Search run complete: ${totalNew} new`,
          description: lines.join("\n").slice(0, 4000),
          footer: {
            text: `${summaries.length} searches · ${totalFound} listings found · sort: ${sortLabel}`,
          },
          timestamp: new Date().toISOString(),
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Summary webhook returned ${res.status} ${res.statusText}`);
}

/** Posts a short alert to the notification channel (falls back to console). Never throws. */
export async function postAlert(title: string, description: string, level: "error" | "warn" = "error") {
  console.error(`[alert] ${title}: ${description}`);
  try {
    const webhook = getNotiWebhookUrl();
    if (!webhook) {
      debug.warn("discord", "alert not posted: DISCORD_NOTI_WEBHOOK_URL not set", { title });
      return;
    }
    const res = await fetch(webhook, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        embeds: [
          {
            title,
            description: description.slice(0, 4000),
            color: level === "error" ? 0xe74c3c : 0xf1c40f,
            timestamp: new Date().toISOString(),
          },
        ],
      }),
    });
    debug.info("discord", "alert posted", { title, status: res.status });
  } catch (err) {
    debug.error("discord", "alert post failed", err, { title });
  }
}

/** "Posted <date> (relative)" using Discord timestamps, or "" if unknown. */
function postedLine(iso?: string): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return "";
  const t = Math.floor(ms / 1000);
  return `Posted <t:${t}:D> (<t:${t}:R>)`;
}

export async function postToDiscord(searchName: string, items: DiscordItem[]) {
  const webhook = getWebhookUrl();
  const threads = loadThreads();
  const embeds = items.map(({ l, year, km }) => ({
    title: (l.title || "Listing").slice(0, 256),
    url: l.url,
    description: [
      l.price ? `**${l.price}**` : "",
      [year ? `Year ${year}` : "", km ? `~${km.toLocaleString()} km` : ""]
        .filter(Boolean)
        .join(" · "),
      l.location,
      postedLine(l.postedDate),
    ]
      .filter(Boolean)
      .join("\n"),
    image: l.imageUrl ? { url: l.imageUrl } : undefined,
    footer: { text: searchName },
  }));

  // Discord allows max 10 embeds per message
  for (let i = 0; i < embeds.length; i += 10) {
    const batch = embeds.slice(i, i + 10);
    const send = (threadId?: string) => {
      const u = new URL(webhook);
      u.searchParams.set("wait", "true");
      if (threadId) u.searchParams.set("thread_id", threadId);
      return fetch(u, {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          threadId
            ? { embeds: batch }
            : { embeds: batch, thread_name: searchName.slice(0, 100) },
        ),
      });
    };

    let res = await send(threads[searchName]);
    if (res.status === 404 && threads[searchName]) {
      // Thread was deleted: create a fresh one.
      delete threads[searchName];
      res = await send();
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Discord returned ${res.status} ${res.statusText} ${detail}`.trim());
    }
    if (!threads[searchName]) {
      const msg = (await res.json()) as { channel_id?: string };
      if (msg.channel_id) {
        threads[searchName] = msg.channel_id;
        saveThreads(threads);
      }
    }
    if (i + 10 < embeds.length) await new Promise((r) => setTimeout(r, 1000));
  }
}
