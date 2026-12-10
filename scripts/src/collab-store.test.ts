import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFile } from "node:fs/promises";
import { pool } from "@workspace/db";
import { PostgresCollabStore } from "./collab-store";

after(() => pool.end());

test("Collab submissions persist atomically in isolated feature tables", async () => {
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
      spots integer NOT NULL CONSTRAINT alpha_collab_submissions_spots_range
        CHECK (spots BETWEEN 1 AND 1000000),
      status text NOT NULL DEFAULT 'pending',
      message_channel_id text,
      message_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (guild_id, submitter_user_id, project_identity)
    )`);
    await connection.query(
      `INSERT INTO alpha_collab_submissions
       (guild_id, submitter_user_id, submitter_username, project_identity, project_url, spots)
       VALUES ('existing-guild', 'existing-cm', 'Existing CM', 'existing-project',
         'https://x.com/existing-project', 42)`,
    );
    const removeSpotsMigration = await readFile(
      new URL("../../docs/sql/alpha-collabs-remove-spots.sql", import.meta.url),
      "utf8",
    );
    await connection.query(removeSpotsMigration.replaceAll("public.", "pg_temp."));
    const preserved = await connection.query(
      `SELECT id, project_url FROM alpha_collab_submissions
       WHERE guild_id = 'existing-guild' AND project_identity = 'existing-project'`,
    );
    assert.equal(preserved.rows.length, 1);
    assert.equal(preserved.rows[0]?.project_url, "https://x.com/existing-project");
    const spotsColumn = await connection.query(
      `SELECT count(*)::int AS count FROM pg_attribute
       WHERE attrelid = 'pg_temp.alpha_collab_submissions'::regclass
         AND attname = 'spots' AND NOT attisdropped`,
    );
    assert.equal(spotsColumn.rows[0]?.count, 0);
    await connection.query(`CREATE TEMP TABLE alpha_collab_status_history (
      id serial PRIMARY KEY,
      submission_id integer NOT NULL REFERENCES alpha_collab_submissions(id) ON DELETE CASCADE,
      guild_id text NOT NULL,
      actor_user_id text NOT NULL,
      status text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await connection.query("CREATE TEMP TABLE unrelated_bot_data (id integer PRIMARY KEY)");
    await connection.query("INSERT INTO unrelated_bot_data VALUES (1)");
    const store = new PostgresCollabStore({
      async connect() {
        return {
          query: (sql: string, values?: unknown[]) =>
            connection.query(sql, values as unknown[]),
          release() {},
        };
      },
    });
    const submission = (userId: string) => ({
      guildId: "test-guild",
      submitterUserId: userId,
      submitterUsername: `cm-${userId}`,
      projectIdentity: "quackiezzz",
      projectUrl: "https://x.com/quackiezzz",
    });

    const first = await store.createSubmission(submission("cm-1"));
    assert.equal(first.submission.status, "pending");
    assert.equal("spots" in first.submission, false);
    assert.equal(first.duplicate, false);
    assert.equal(first.existingDistinctSubmitters, 0);
    assert.equal(
      (await store.createSubmission(submission("cm-2"))).existingDistinctSubmitters,
      1,
    );
    const duplicate = await store.createSubmission(submission("cm-1"));
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.submission.id, first.submission.id);

    assert.equal(
      await store.updateStatus(
        first.submission.id,
        "test-guild",
        "cm-1",
        "reached_out",
      ),
      true,
    );
    const history = await connection.query(
      "SELECT status FROM alpha_collab_status_history WHERE submission_id=$1 ORDER BY id",
      [first.submission.id],
    );
    assert.deepEqual(history.rows.map((row) => row.status), [
      "pending",
      "reached_out",
    ]);

    assert.equal(await store.deleteAll(), 3);
    const remainingHistory = await connection.query(
      "SELECT count(*)::int AS count FROM alpha_collab_status_history",
    );
    const unrelated = await connection.query(
      "SELECT count(*)::int AS count FROM unrelated_bot_data",
    );
    assert.equal(remainingHistory.rows[0]?.count, 0);
    assert.equal(unrelated.rows[0]?.count, 1);
  } finally {
    await connection.query("DROP TABLE IF EXISTS alpha_collab_status_history");
    await connection.query("DROP TABLE IF EXISTS alpha_collab_submissions");
    await connection.query("DROP TABLE IF EXISTS unrelated_bot_data");
    connection.release();
  }
});
