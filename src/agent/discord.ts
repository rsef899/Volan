import type { MarketplaceListing } from "../mcp/src/facebook/types.js";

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

export async function postToDiscord(searchName: string, items: DiscordItem[]) {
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

  // Discord allows max 10 embeds per message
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
