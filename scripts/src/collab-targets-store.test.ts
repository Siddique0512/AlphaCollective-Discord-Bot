import assert from "node:assert/strict";
import { after, test } from "node:test";
import { pool } from "@workspace/db";
import { PostgresCollabTargetStore } from "./collab-targets-store";

after(() => pool.end());

test("target storage skips completed projects, upserts links, and retains one message reference", async () => {
  assert.notEqual(process.env.NODE_ENV, "production", "Must not run write tests in production.");
  const connection = await pool.connect();
  try {
    await connection.query(`CREATE TEMP TABLE alpha_collab_submissions (
      id serial PRIMARY KEY,
      guild_id text NOT NULL,
      submitter_user_id text NOT NULL,
      submitter_username text NOT NULL,
      project_identity text NOT NULL,
      project_url text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      message_channel_id text,
      message_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await connection.query(`CREATE TEMP TABLE alpha_collab_targets (
      id serial PRIMARY KEY,
      guild_id text NOT NULL,
      project_identity text NOT NULL,
      project_url text NOT NULL,
      contact_type text,
      contact_value text,
      claimed_by_user_id text,
      status_snapshot text,
      created_by_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(guild_id, project_identity)
    )`);
    await connection.query(`CREATE TEMP TABLE alpha_collab_target_settings (
      guild_id text PRIMARY KEY,
      channel_id text NOT NULL,
      message_id text NOT NULL,
      previous_channel_id text,
      previous_message_id text,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await connection.query(
      `INSERT INTO alpha_collab_submissions
       (guild_id, submitter_user_id, submitter_username, project_identity, project_url, status)
       VALUES
       ('test-guild', 'cm-1', 'CM One', 'pending-project', 'https://x.com/pending-project', 'pending'),
       ('test-guild', 'cm-2', 'CM Two', 'complete-project', 'https://x.com/complete-project', 'completed')`,
    );

    const createStore = () => new PostgresCollabTargetStore({
      async connect() {
        return {
          query: (sql: string, values?: unknown[]) =>
            connection.query(sql, values as unknown[]),
          release() {},
        };
      },
    });
    const store = createStore();
    const input = [
      {
        projectIdentity: "pending-project",
        projectUrl: "https://x.com/pending-project",
        contactType: "discord" as const,
        contactValue: "<@123456789012345678>",
      },
      {
        projectIdentity: "complete-project",
        projectUrl: "https://x.com/complete-project",
        contactType: null,
        contactValue: null,
      },
    ];
    assert.deepEqual(
      await store.upsertTargets("test-guild", "owner", input),
      { saved: 1, skippedCompleted: 1 },
    );
    assert.deepEqual(
      await store.upsertTargets("test-guild", "owner", [{
        ...input[0]!,
        contactType: "x",
        contactValue: "@new_contact",
      }]),
      { saved: 1, skippedCompleted: 0 },
    );

    let targets = await store.listTargets("test-guild");
    assert.equal(targets.length, 1);
    assert.equal(targets[0]?.status, "pending");
    assert.equal(targets[0]?.contactType, "x");
    assert.equal(targets[0]?.contactValue, "@new_contact");

    await connection.query(
      `UPDATE alpha_collab_submissions
       SET status = 'reached_out', updated_at = now()
       WHERE project_identity = 'pending-project'`,
    );
    targets = await store.listTargets("test-guild");
    assert.equal(targets[0]?.status, "reached_out");
    const targetId = targets[0]!.id;
    assert.equal(
      await store.updateTarget("test-guild", "pending-project", {
        projectIdentity: "renamed-project",
        projectUrl: "https://x.com/renamed-project",
        contactType: "discord",
        contactValue: "<@123456789012345678>",
      }),
      "updated",
    );
    targets = await store.listTargets("test-guild");
    assert.equal(targets[0]?.id, targetId);
    assert.equal(targets[0]?.projectIdentity, "renamed-project");
    assert.equal(targets[0]?.status, "reached_out");
    assert.equal(targets[0]?.statusSnapshot, "reached_out");
    assert.equal(
      await store.updateTarget("test-guild", "missing-project", input[0]!),
      "missing",
    );
    await store.upsertTargets("test-guild", "owner", [{
      projectIdentity: "other-project",
      projectUrl: "https://x.com/other-project",
      contactType: null,
      contactValue: null,
    }]);
    assert.equal(
      await store.updateTarget("test-guild", "renamed-project", {
        projectIdentity: "other-project",
        projectUrl: "https://x.com/other-project",
        contactType: null,
        contactValue: null,
      }),
      "conflict",
    );
    const claims = await Promise.all([
      store.claimTarget("test-guild", "renamed-project", "cm-one"),
      store.claimTarget("test-guild", "renamed-project", "cm-two"),
    ]);
    assert.equal(claims.filter((claim) => claim === "claimed").length, 1);
    assert.equal(claims.filter((claim) => claim === "already_claimed").length, 1);
    targets = await store.listTargets("test-guild");
    assert.ok(["cm-one", "cm-two"].includes(targets[0]!.claimedByUserId!));
    const claimant = targets[0]!.claimedByUserId!;
    assert.equal(
      (await createStore().listTargets("test-guild")).find((target) =>
        target.projectIdentity === "renamed-project"
      )?.claimedByUserId,
      claimant,
      "claim state is read from storage by a fresh store instance",
    );
    assert.equal(
      await store.unclaimTarget("test-guild", "renamed-project", "someone-else"),
      "not_claimant",
    );
    assert.equal(
      await store.unclaimTarget("test-guild", "renamed-project", claimant),
      "unclaimed",
    );
    assert.equal(
      await store.assignTargetClaim("test-guild", "renamed-project", "cm-owner-assigned"),
      true,
    );
    assert.equal(
      (await store.listTargets("test-guild")).find((target) =>
        target.projectIdentity === "renamed-project"
      )?.claimedByUserId,
      "cm-owner-assigned",
    );
    assert.equal(
      await store.assignTargetClaim("test-guild", "renamed-project", null),
      true,
    );

    assert.equal(
      await store.updateTarget("test-guild", "renamed-project", {
        projectIdentity: "complete-project",
        projectUrl: "https://x.com/complete-project",
        contactType: null,
        contactValue: null,
      }),
      "completed",
    );

    await store.saveMessageReference({
      guildId: "test-guild",
      channelId: "new-channel",
      messageId: "new-message",
      previousChannelId: "old-channel",
      previousMessageId: "old-message",
    });
    assert.deepEqual(await store.getMessageReference("test-guild"), {
      guildId: "test-guild",
      channelId: "new-channel",
      messageId: "new-message",
      previousChannelId: "old-channel",
      previousMessageId: "old-message",
    });
    await store.clearPreviousMessageReference("test-guild");
    assert.equal(
      (await store.getMessageReference("test-guild"))?.previousMessageId,
      null,
    );

    assert.equal(await store.removeTarget("test-guild", "renamed-project"), true);
    assert.equal(await store.removeTarget("test-guild", "renamed-project"), false);
    assert.equal(
      await store.unclaimTarget("test-guild", "renamed-project", "cm-one"),
      "missing",
    );
    await store.upsertTargets("test-guild", "owner", [{
      projectIdentity: "renamed-project",
      projectUrl: "https://x.com/renamed-project",
      contactType: null,
      contactValue: null,
    }]);
    await connection.query(
      `UPDATE alpha_collab_submissions
       SET project_identity = 'renamed-project', status = 'completed', updated_at = now()
       WHERE project_identity = 'pending-project'`,
    );
    assert.equal(await store.pruneCompletedTargets("test-guild"), 1);
    assert.deepEqual((await store.listTargets("test-guild")).map((target) =>
      target.projectIdentity
    ), ["other-project"]);
    assert.equal(await store.removeTarget("test-guild", "renamed-project"), false);
    assert.equal(
      await store.withSetupLock("test-guild", async () => "serialized"),
      "serialized",
    );
  } finally {
    await connection.query("DROP TABLE IF EXISTS alpha_collab_target_settings");
    await connection.query("DROP TABLE IF EXISTS alpha_collab_targets");
    await connection.query("DROP TABLE IF EXISTS alpha_collab_submissions");
    connection.release();
  }
});
