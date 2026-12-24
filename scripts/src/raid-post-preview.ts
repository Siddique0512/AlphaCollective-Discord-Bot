import { EmbedBuilder, escapeMarkdown } from "discord.js";

function imageUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 1500) return;
  if (/^https:\/\/pbs\.twimg\.com\/[\w./?&=%:-]+$/.test(value)) return value;
  return undefined;
}

const cache = new Map<string, { until: number; preview?: EmbedBuilder }>();

// Only send the public post path. Never forward Discord identifiers or credentials.
export async function raidPostPreview(postUrl: string, request = fetch) {
  const match = /^https:\/\/(?:x|twitter)\.com\/(\w{1,15})\/status\/(\d{1,20})$/.exec(postUrl);
  if (!match) return;
  const cached = cache.get(postUrl);
  if (cached && cached.until > Date.now()) return cached.preview;

  let preview: EmbedBuilder | undefined;
  try {
    const response = await request(`https://api.vxtwitter.com/${match[1]}/status/${match[2]}`, {
      signal: AbortSignal.timeout(3500), redirect: "error",
    });
    if (!response.ok) throw new Error("Preview unavailable");
    const post = await response.json() as {
      tweetID?: string; possibly_sensitive?: boolean; user_screen_name?: unknown;
      user_name?: unknown; text?: unknown; user_profile_image_url?: unknown;
      media_extended?: { type?: string; url?: unknown; thumbnail_url?: unknown }[];
      mediaURLs?: unknown[];
    };
    if (post.tweetID === match[2] && !post.possibly_sensitive &&
        typeof post.user_screen_name === "string" && /^\w{1,15}$/.test(post.user_screen_name)) {
      const name = typeof post.user_name === "string" ? post.user_name.trim().slice(0, 64) : "";
      const text = typeof post.text === "string" ? post.text.trim() : "";
      const avatar = imageUrl(post.user_profile_image_url);
      const media = post.media_extended?.[0];
      const image = imageUrl(media?.type === "image" ? media.url : undefined)
        ?? imageUrl(media?.thumbnail_url) ?? imageUrl(post.mediaURLs?.[0]);
      const card = new EmbedBuilder()
        .setColor(0x529bff)
        .setTitle(name || `@${post.user_screen_name}`)
        .setURL(postUrl)
        .setDescription(`**@${escapeMarkdown(post.user_screen_name)}**` +
          (text ? "\n\n" + escapeMarkdown(text.slice(0, 500)) + (text.length > 500 ? "…" : "") : ""));
      if (avatar) card.setThumbnail(avatar);
      if (image) card.setImage(image);
      card.toJSON();
      preview = card;
    }
  } catch {
    // The original linked raid remains usable when a post is unavailable.
  }
  if (cache.size >= 100) cache.delete(cache.keys().next().value!);
  cache.set(postUrl, { preview, until: Date.now() + (preview ? 300_000 : 30_000) });
  return preview;
}
