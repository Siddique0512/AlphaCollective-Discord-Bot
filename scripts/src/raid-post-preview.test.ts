import assert from "node:assert/strict";
import { test } from "node:test";
import { raidPostPreview } from "./raid-post-preview";

test("only matching public posts get previews, with trusted images", async () => {
  const post = { tweetID: "12", user_screen_name: "brand", text: "New post",
    user_profile_image_url: "https://pbs.twimg.com/profile_images/a.jpg",
    media_extended: [{ type: "image", url: "https://pbs.twimg.com/media/test.jpg" }] };
  const preview = await raidPostPreview("https://x.com/brand/status/12", async () => Response.json(post));
  assert.equal(preview?.data.image?.url, post.media_extended[0]!.url);
  assert.equal(preview?.data.thumbnail?.url, post.user_profile_image_url);
  assert.equal(await raidPostPreview("https://x.com/brand/status/13", async () => Response.json(post)), undefined);
  assert.equal(await raidPostPreview("https://x.com/brand/status/14", async () => {
    throw new Error("timeout");
  }), undefined);
  const safe = await raidPostPreview("https://x.com/brand/status/15", async () =>
    Response.json({ ...post, tweetID: "15", media_extended: [], mediaURLs: ["https://example.org/a.png"] }));
  assert.ok(safe);
  assert.equal(safe.data.image, undefined);
});
