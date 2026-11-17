import assert from "node:assert/strict";
import { after, test } from "node:test";
import { pool } from "@workspace/db";
import { PostgresCollectWalletStore } from "./collect-wallet-service";

after(() => pool.end());

test("wallet collection persistence is guild/request scoped and duplicate-safe in isolated temp tables", async () => {
  assert.notEqual(process.env.NODE_ENV, "production", "Must not run write tests in production.");
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    // These temporary tables exist only in this connection and transaction.
    // ROLLBACK removes them and leaves persistent databases untouched.
    await connection.query(`CREATE TEMP TABLE alpha_collect_wallet_requests (
      id serial PRIMARY KEY,
      guild_id text NOT NULL,
      project_name text NOT NULL,
      eligible_user_ids text[] NOT NULL DEFAULT '{}',
      chain text,
      deadline timestamptz,
      channel_id text NOT NULL,
      message_id text,
      status text NOT NULL DEFAULT 'draft',
      created_by text NOT NULL,
      displayed_submissions integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (guild_id, id)
    ) ON COMMIT DROP`);
    await connection.query(`CREATE TEMP TABLE alpha_collect_wallet_submissions (
      guild_id text NOT NULL,
      request_id integer NOT NULL,
      user_id text NOT NULL,
      username text NOT NULL,
      wallet_ciphertext text NOT NULL,
      submitted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (request_id, user_id),
      FOREIGN KEY (guild_id, request_id)
        REFERENCES alpha_collect_wallet_requests (guild_id, id)
        ON DELETE RESTRICT
    ) ON COMMIT DROP`);
    const store = new PostgresCollectWalletStore(connection as unknown as typeof pool);
    const req = await store.createRequest({
      guildId: "guild-a",
      projectName: "Same project",
      eligibleUserIds: ["eligible-user"],
      chain: null,
      deadline: null,
      channelId: "channel-a",
      createdBy: "staff",
    });
    await store.activateRequest(req.guildId, req.id, "message-a");
    const sameNameDifferentRequest = await store.createRequest({
      guildId: "guild-a",
      projectName: "Same project",
      eligibleUserIds: ["other-user"],
      chain: "evm",
      deadline: null,
      channelId: "channel-b",
      createdBy: "staff",
    });
    await store.activateRequest(sameNameDifferentRequest.guildId, sameNameDifferentRequest.id, "message-b");
    const scheduled = await store.createRequest({
      guildId: "guild-a",
      projectName: "Timed request",
      eligibleUserIds: ["eligible-user"],
      chain: null,
      deadline: new Date(Date.now() + 60_000),
      channelId: "channel-timed",
      createdBy: "staff",
    });
    await store.activateRequest(scheduled.guildId, scheduled.id, "message-timed");
    assert.equal(
      (await store.nextDeadline("guild-a"))?.getTime(),
      scheduled.deadline?.getTime(),
    );
    assert.equal(await store.nextDeadline("other-guild"), undefined);

    assert.deepEqual(
      await store.getSubmissionAccess("guild-a", req.id, "eligible-user"),
      { request: { ...req, status: "open", messageId: "message-a" }, state: "ready" },
    );
    assert.equal(
      await store.getSubmissionAccess("guild-a", req.id, "stranger").then((result) => result.state),
      "not_eligible",
    );
    assert.equal(
      await store.getSubmissionAccess("other-guild", req.id, "eligible-user").then((result) => result.state),
      "not_found",
    );

    const results = await Promise.all([
      store.insertSubmission("guild-a", req.id, "eligible-user", "alice", "ciphertext-a"),
      store.insertSubmission("guild-a", req.id, "eligible-user", "alice", "ciphertext-b"),
    ]);
    assert.deepEqual(results.sort(), ["duplicate", "submitted"]);
    assert.equal(await store.submissionCount("guild-a", req.id), 1);
    assert.equal(
      await store.getSubmissionAccess("guild-a", req.id, "eligible-user").then((result) => result.state),
      "duplicate",
    );
    assert.equal(await store.listSubmissions("guild-a", sameNameDifferentRequest.id).then((rows) => rows.length), 0);
    assert.equal(await store.listSubmissions("other-guild", req.id).then((rows) => rows.length), 0);

    const secondRequestResult = await store.insertSubmission(
      "guild-a",
      sameNameDifferentRequest.id,
      "other-user",
      "bob",
      "ciphertext-other-request",
    );
    assert.equal(secondRequestResult, "submitted");
    assert.equal(await store.submissionCount("guild-a", req.id), 1);
    assert.equal(await store.submissionCount("guild-a", sameNameDifferentRequest.id), 1);

    const expired = await store.createRequest({
      guildId: "guild-a",
      projectName: "Expired",
      eligibleUserIds: ["eligible-user"],
      chain: "btc",
      deadline: new Date(Date.now() - 1_000),
      channelId: "channel-c",
      createdBy: "staff",
    });
    await store.activateRequest(expired.guildId, expired.id, "message-c");
    assert.equal(
      await store.insertSubmission("guild-a", expired.id, "eligible-user", "alice", "ciphertext-expired"),
      "closed",
    );
    assert.equal(await store.submissionCount("guild-a", expired.id), 0);
    const due = await store.listNeedsSync("guild-a");
    assert.ok(due.some((row) => row.id === expired.id && row.submittedCount === 0));
    await store.syncDisplayed("guild-a", expired.id, 0, true);
    assert.equal((await store.getRequest("guild-a", expired.id))?.status, "expired");
  } finally {
    await connection.query("ROLLBACK");
    connection.release();
  }
});
