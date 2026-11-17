import assert from "node:assert/strict";
import { test } from "node:test";
import {
  startDeadlineMaintenance,
  type DeadlineTimer,
} from "./deadline-maintenance";
import { auctionMaintenanceIntervalMs } from "./auction-discord";
import { raidMaintenanceIntervalMs } from "./raid-discord";
import { marketplaceMaintenanceIntervalMs } from "./marketplace-discord";
import { mintAlertsPollIntervalMs } from "./mint-worker";

function fakeTimers() {
  const queued: Array<{
    callback: () => void;
    delayMs: number;
    cancelled: boolean;
  }> = [];
  const timer: DeadlineTimer = (callback, delayMs) => {
    const entry = { callback, delayMs, cancelled: false };
    queued.push(entry);
    return () => { entry.cancelled = true; };
  };
  return {
    timer,
    queued,
    async fireNext() {
      let entry: (typeof queued)[number] | undefined;
      for (const item of queued) {
        if (!item.cancelled) entry = item;
      }
      if (!entry) throw new Error("No scheduled timer.");
      entry.cancelled = true;
      entry.callback();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    active() {
      return queued.filter((entry) => !entry.cancelled);
    },
  };
}

test("deadline maintenance sleeps while idle and wakes only for an actual state change", async () => {
  const timers = fakeTimers();
  let dueRuns = 0;
  let nextReads = 0;
  const maintenance = startDeadlineMaintenance({
    async runDue() { dueRuns++; },
    async nextDeadline() { nextReads++; return undefined; },
    onError(error) { throw error; },
    timer: timers.timer,
  });
  assert.equal(timers.active()[0]?.delayMs, 0);
  await timers.fireNext();
  assert.equal(dueRuns, 1);
  assert.equal(nextReads, 1);
  assert.deepEqual(timers.active(), []);

  maintenance.wake();
  assert.equal(timers.active()[0]?.delayMs, 0);
  await timers.fireNext();
  assert.equal(dueRuns, 2);
  assert.equal(nextReads, 2);
  assert.deepEqual(timers.active(), []);
  maintenance.stop();
});

test("deadline maintenance schedules the nearest deadline and backs off failed due work", async () => {
  const timers = fakeTimers();
  let currentTime = 10_000;
  let fail = false;
  const maintenance = startDeadlineMaintenance({
    async runDue() {
      if (fail) throw new Error("transient");
      return undefined;
    },
    async nextDeadline() { return new Date(fail ? 5_000 : 25_000); },
    onError() {},
    now: () => currentTime,
    retryAfterMs: 60_000,
    timer: timers.timer,
  });
  await timers.fireNext();
  assert.equal(timers.active()[0]?.delayMs, 15_000);

  fail = true;
  maintenance.wake();
  await timers.fireNext();
  assert.equal(timers.active()[0]?.delayMs, 60_000);
  currentTime += 60_000;
  maintenance.stop();
});

test("AlphaCollective maintenance polling remains at the requested fixed intervals", async () => {
  assert.equal(auctionMaintenanceIntervalMs, 30 * 60 * 1000);
  assert.equal(raidMaintenanceIntervalMs, 30 * 60 * 1000);
  assert.equal(marketplaceMaintenanceIntervalMs, 5 * 60 * 1000);
  assert.equal(mintAlertsPollIntervalMs, 60 * 1000);

  for (const pollEveryMs of [auctionMaintenanceIntervalMs, marketplaceMaintenanceIntervalMs]) {
    const timers = fakeTimers();
    const maintenance = startDeadlineMaintenance({
      async runDue() {},
      async nextDeadline() { return undefined; },
      onError(error) { throw error; },
      pollEveryMs,
      timer: timers.timer,
    });
    await timers.fireNext();
    assert.equal(timers.active()[0]?.delayMs, pollEveryMs);
    maintenance.stop();
  }
});
