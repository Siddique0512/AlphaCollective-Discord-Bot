import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCollabOutreachCheck,
  buildCollabSubmissionMessage,
  isValidCollabChannelId,
  normalizeXProject,
  shouldWarnAboutExistingCollabSubmitters,
} from "./collab-domain";

test("X profile variants normalize to one identity", () => {
  const expected = { identity: "quackiezzz", url: "https://x.com/quackiezzz" };
  assert.deepEqual(normalizeXProject("https://x.com/Quackiezzz"), expected);
  assert.deepEqual(normalizeXProject("www.twitter.com/QUACKIEZZZ/"), expected);
  assert.deepEqual(normalizeXProject("@Quackiezzz"), expected);
  assert.equal(normalizeXProject("https://x.com/Quackiezzz/status/123"), null);
});

test("submission channel values are bounded and validated", () => {
  assert.equal(isValidCollabChannelId("1578778236068823163"), true);
  assert.equal(isValidCollabChannelId(undefined), false);
});

test("submission copy uses the project and plain submitter name only", () => {
  assert.equal(
    buildCollabSubmissionMessage({
      projectUrl: "https://x.com/quackiezzz",
      submitterUsername: "TestCM",
    }),
    "📋 New Collab Submission!\nProject: https://x.com/quackiezzz\nSubmitted by: TestCM",
  );
});

test("outreach check returns the exact empty result and a live relative timestamp", () => {
  assert.equal(buildCollabOutreachCheck([]), "None. GO ATTACK!!!");
  const updatedAt = new Date("2026-12-05T10:00:14Z");
  const result = buildCollabOutreachCheck([
    {
      projectUrl: "https://x.com/quackiezzz",
      submitterUserId: "123456789012345678",
      status: "pending",
      updatedAt,
    },
  ]);
  assert.match(result, /<@123456789012345678> — pending/);
  assert.match(result, /Project: https:\/\/x\.com\/quackiezzz/);
  assert.match(result, /Updates: <t:1796464814:R>/);
  assert.equal(shouldWarnAboutExistingCollabSubmitters(2), false);
  assert.equal(shouldWarnAboutExistingCollabSubmitters(3), true);
});
