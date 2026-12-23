import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { acquireBotInstanceLock } from "./bot-instance-lock";

function fakeConnection(locked = true) {
  const listeners: Record<string, () => void> = {};
  const released: boolean[] = [];
  const queries: string[][] = [];
  return {
    listeners, released, queries,
    async query(text: string, values?: string[]) {
      queries.push([text, ...(values ?? [])]);
      return { rows: [{ locked }] };
    },
    on(event: string, listener: () => void) { listeners[event] = listener; },
    release(destroy?: boolean) { released.push(destroy === true); },
  };
}

test("holds a dedicated lock until shutdown and ignores expected disconnect", async () => {
  const connection = fakeConnection();
  let lost = 0;
  const release = await acquireBotInstanceLock(connection, "application", () => { lost++; });
  assert.equal(connection.released.length, 0);
  assert.equal(connection.queries[0][1], "alphacollective:gateway:application");
  release();
  connection.listeners.end();
  assert.deepEqual(connection.released, [true]);
  assert.equal(lost, 0);
});

test("refuses a duplicate instance before login", async () => {
  const connection = fakeConnection(false);
  await assert.rejects(acquireBotInstanceLock(connection, "application", () => {}), /already running/);
  assert.deepEqual(connection.released, [true]);
});

test("fails closed when the lock connection is lost", async () => {
  const connection = fakeConnection();
  let lost = 0;
  const release = await acquireBotInstanceLock(connection, "application", () => { lost++; });
  connection.listeners.error();
  connection.listeners.end();
  assert.equal(lost, 1);
  assert.deepEqual(connection.released, [true]);
  release();
  assert.deepEqual(connection.released, [true]);
});

test("heartbeat query failure stops processing and destroys the uncertain lock session", async () => {
  const connection = fakeConnection();
  let lost = 0;
  let processing = false;
  const initialQuery = connection.query;
  connection.query = async (text: string, values?: string[]) => {
    if (text === "SELECT TRUE AS locked") {
      connection.queries.push([text, ...(values ?? [])]);
      throw new Error("simulated temporary database disconnect");
    }
    return initialQuery(text, values);
  };

  const release = await acquireBotInstanceLock(
    connection,
    "application",
    () => {
      processing = false;
      lost++;
    },
    { heartbeatMs: 5, heartbeatTimeoutMs: 20 },
  );
  processing = true;
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(lost, 1);
  assert.equal(processing, false);
  assert.deepEqual(connection.released, [true]);
  assert.equal(connection.queries.filter(([query]) => query === "SELECT TRUE AS locked").length, 1);
  release();
  assert.deepEqual(connection.released, [true]);
});

test("a stalled heartbeat times out and invokes lock-loss handling exactly once", async () => {
  const connection = fakeConnection();
  let lost = 0;
  const initialQuery = connection.query;
  connection.query = async (text: string, values?: string[]) => {
    if (text === "SELECT TRUE AS locked") {
      connection.queries.push([text, ...(values ?? [])]);
      return new Promise(() => {});
    }
    return initialQuery(text, values);
  };

  const release = await acquireBotInstanceLock(
    connection,
    "application",
    () => { lost++; },
    { heartbeatMs: 5, heartbeatTimeoutMs: 10 },
  );
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(lost, 1);
  assert.deepEqual(connection.released, [true]);
  release();
  assert.deepEqual(connection.released, [true]);
});

test("a restarted worker must acquire a fresh session lock before processing resumes", async () => {
  const previous = fakeConnection();
  let previousWorkerProcessing = true;
  let previousRelease: (() => void) | undefined;
  previousRelease = await acquireBotInstanceLock(
    previous,
    "application",
    () => { previousWorkerProcessing = false; },
    { heartbeatMs: 60_000 },
  );
  previous.listeners.error();
  assert.equal(previousWorkerProcessing, false);
  assert.deepEqual(previous.released, [true]);

  const replacement = fakeConnection();
  let replacementProcessing = false;
  const replacementRelease = await acquireBotInstanceLock(
    replacement,
    "application",
    () => { replacementProcessing = false; },
    { heartbeatMs: 60_000 },
  );
  replacementProcessing = true;

  assert.equal(replacementProcessing, true);
  assert.equal(replacement.queries[0]?.[0], "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked");
  previousRelease();
  replacementRelease();
});

test("rolling handoff waits without acquiring ownership twice or releasing the old owner's lock", async () => {
  const connection = fakeConnection();
  let attempts = 0;
  let warnings = 0;
  connection.query = async (text: string, values?: string[]) => {
    connection.queries.push([text, ...(values ?? [])]);
    return { rows: [{ locked: ++attempts >= 3 }] };
  };
  const release = await acquireBotInstanceLock(connection, "application", () => {}, {
    waitForRelease: true, retryMs: 1, onWaiting: () => { warnings++; },
  });
  assert.equal(attempts, 3);
  assert.equal(warnings, 1);
  assert.equal(connection.released.length, 0);
  assert.ok(connection.queries.every(query => query[0].startsWith("SELECT pg_try_advisory_lock")));
  release();
  assert.deepEqual(connection.released, [true]);
});

test("shutdown cancels a waiting candidate and closes its connection without gaining ownership", async () => {
  const connection = fakeConnection(false);
  const controller = new AbortController();
  const acquiring = acquireBotInstanceLock(connection, "application", () => {}, {
    waitForRelease: true, retryMs: 60_000, signal: controller.signal,
    onWaiting: () => controller.abort(),
  });
  await assert.rejects(acquiring, { name: "AbortError" });
  assert.deepEqual(connection.released, [true]);
});

test("PostgreSQL permits only one gateway owner and releases ownership on disconnect", async () => {
  const { pool } = await import("@workspace/db");
  const application = `lock-test-${randomUUID()}`;
  let release: (() => void) | undefined;
  let releaseReplacement: (() => void) | undefined;
  try {
    release = await acquireBotInstanceLock(await pool.connect(), application, () => {});
    await assert.rejects(
      acquireBotInstanceLock(await pool.connect(), application, () => {}),
      /already running/,
    );
    release();
    release = undefined;
    // A separate query proves the disconnected session has finished closing.
    // Retry only the test's non-mutating lock acquisition, never a live gateway.
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        releaseReplacement = await acquireBotInstanceLock(await pool.connect(), application, () => {});
        break;
      } catch (error) {
        if (attempt === 19) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    assert.ok(releaseReplacement);
  } finally {
    release?.();
    releaseReplacement?.();
    await pool.end();
  }
});
