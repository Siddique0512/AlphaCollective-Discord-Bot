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
  await acquireBotInstanceLock(connection, "application", () => { lost++; });
  connection.listeners.error();
  assert.equal(lost, 1);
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
