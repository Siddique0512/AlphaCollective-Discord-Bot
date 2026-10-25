import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { EmbedBuilder } from "discord.js";

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(address, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) blocked.addSubnet(address, prefix, "ipv6");

export function publicImageAddress(address: string) {
  return isIP(address) === 4 ? !blocked.check(address, "ipv4") :
    isIP(address) === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

export function savedAuctionImageUrl(value: string | null | undefined): string | undefined {
  if (!value || value.length > 2048) return;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
      host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      (isIP(host) && !publicImageAddress(host))) return;
    return value; // Return the exact saved URL, never a replacement or discovered banner.
  } catch {
    return;
  }
}

type ImageResponse = { status: number; type?: string; redirect?: string };
/** DNS is checked and pinned by the socket's lookup; redirects are checked separately. */
function checkRemoteImage(url: string): Promise<ImageResponse> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "GET", headers: { Range: "bytes=0-0", "User-Agent": "AlphaCollective-ImageCheck/1" },
      signal: AbortSignal.timeout(4_000),
      lookup(host, _options, callback) {
        lookup(host, { all: true }, (error, addresses) => {
          if (error) { callback(error, "", 4); return; }
          if (!addresses.length || addresses.some(item => !publicImageAddress(item.address))) {
            callback(new Error("Image host must resolve only to public addresses."), "", 4);
            return;
          }
          const first = addresses[0]!;
          if (_options.all) callback(null, addresses);
          else callback(null, first.address, first.family);
        });
      },
    }, response => {
      resolve({ status: response.statusCode ?? 0,
        type: response.headers["content-type"], redirect: response.headers.location });
      response.destroy(); // Inspect headers only, never download the full image.
    });
    req.on("error", reject);
    req.end();
  });
}

/** Optional read-only availability probe; failure must never prevent a winner announcement. */
export async function resolveSavedAuctionImage(
  value: string | null,
  probe: (url: string) => Promise<ImageResponse> = checkRemoteImage,
): Promise<string | undefined> {
  const original = savedAuctionImageUrl(value);
  if (!original) return;
  let target = original;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      if (!savedAuctionImageUrl(target)) return;
      const result = await probe(target);
      if (result.status >= 200 && result.status < 300 &&
        /^image\/(?:png|jpe?g|gif|webp|avif)(?:;|$)/i.test(result.type ?? "")) return original;
      if (![301, 302, 303, 307, 308].includes(result.status) || !result.redirect) return;
      target = new URL(result.redirect, target).href;
    }
    return;
  } catch {
    return;
  }
}

/** Retry only a definitive pre-delivery image-validation rejection, never a timeout. */
export function imageWasRejected(error: unknown): boolean {
  const value = error as { status?: number; code?: number;
    rawError?: { errors?: { embeds?: Record<string, { image?: unknown }> } } } | null;
  if (value?.status !== 400 || value.code !== 50035) return false;
  return Object.values(value.rawError?.errors?.embeds ?? {}).some(embed => Boolean(embed.image));
}

export function withoutAuctionImages<T extends { embeds: EmbedBuilder[] }>(payload: T): T {
  return { ...payload, embeds: payload.embeds.map(embed => EmbedBuilder.from(embed).setImage(null)) };
}

export async function sendWithOptionalAuctionImage<T extends { embeds: EmbedBuilder[] }, R>(
  payload: T, send: (value: T) => Promise<R>,
): Promise<R> {
  try {
    return await send(payload);
  } catch (error) {
    if (!payload.embeds.some(embed => embed.data.image) || !imageWasRejected(error)) throw error;
    return send(withoutAuctionImages(payload));
  }
}
