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
    await connection.query(
      `INSERT INTO alpha_collab_targets
       (guild_id, project_identity, project_url, status_snapshot, created_by_user_id)
       VALUES ('test-guild', 'legacy-status-project', 'https://x.com/legacy-status-project',
               'reached_out', 'owner')`,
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
    assert.equal(targets.length, 2);
    const pendingTarget = targets.find(
      (target) => target.projectIdentity === "pending-project",
    );
    assert.equal(pendingTarget?.status, "pending");
    assert.equal(pendingTarget?.contactType, "x");
    assert.equal(pendingTarget?.contactValue, "@new_contact");
    assert.equal(
      targets.find((target) => target.projectIdentity === "legacy-status-project")?.status,
      "reached_out",
      "legacy target statuses remain available when no submission row matches",
    );

    await connection.query(
      `UPDATE alpha_collab_submissions
       SET status = 'reached_out', updated_at = now()
       WHERE project_identity = 'pending-project'`,
    );
    targets = await store.listTargets("test-guild");
    assert.equal(
      targets.find((target) => target.projectIdentity === "pending-project")?.status,
      "reached_out",
    );
    await store.upsertTargets("test-guild", "owner", [{
      projectIdentity: "other-project",
      projectUrl: "https://x.com/other-project",
      contactType: null,
      contactValue: null,
    }]);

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

    assert.equal(await store.removeTarget("test-guild", "pending-project"), true);
    assert.equal(await store.removeTarget("test-guild", "pending-project"), false);
    await store.upsertTargets("test-guild", "owner", [{
      projectIdentity: "pending-project",
      projectUrl: "https://x.com/pending-project",
      contactType: null,
      contactValue: null,
    }]);
    await connection.query(
      `UPDATE alpha_collab_submissions
       SET status = 'completed', updated_at = now()
       WHERE project_identity = 'pending-project'`,
    );
    assert.equal(await store.pruneCompletedTargets("test-guild"), 1);
    assert.deepEqual((await store.listTargets("test-guild")).map((target) =>
      target.projectIdentity
    ), ["legacy-status-project", "other-project"]);
    assert.equal(await store.removeTarget("test-guild", "pending-project"), false);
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
