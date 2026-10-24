import { setTimeout as delay } from "node:timers/promises";

// A session lock needs its own connection for the entire gateway lifetime.
// All bot instances using the same database/application must use this lock.
interface LockConnection {
  query(text: string, values?: string[]): Promise<{ rows: { locked: boolean }[] }>;
  on(event: "error" | "end", listener: () => void): unknown;
  release(destroy?: boolean): void;
}

export async function acquireBotInstanceLock(
  connection: LockConnection,
  applicationId: string,
  onLost: () => void,
  options: {
    waitForRelease?: boolean;
    retryMs?: number;
    signal?: AbortSignal;
    onWaiting?: () => void;
  } = {},
): Promise<() => void> {
  let released = false;
  let lossReported = false;
  const lost = () => {
    if (!released && !lossReported) {
      lossReported = true;
      onLost();
    }
  };
  connection.on("error", lost);
  connection.on("end", lost);
  try {
    let waitingReported = false;
    for (;;) {
      options.signal?.throwIfAborted();
      const result = await connection.query(
        "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
        [`alphacollective:gateway:${applicationId}`],
      );
      options.signal?.throwIfAborted();
      if (result.rows[0]?.locked) break;
      if (!options.waitForRelease) {
        throw new Error("Another AlphaCollective bot instance is already running against this database.");
      }
      if (!waitingReported) {
        waitingReported = true;
        options.onWaiting?.();
      }
      // During a rolling Reserved VM publish the previous VM owns the lock
      // until the candidate health API is ready. No Discord login or economy
      // maintenance is allowed before this loop acquires exclusive ownership.
      await delay(options.retryMs ?? 2_000, undefined, { signal: options.signal });
    }
  } catch (error) {
    released = true;
    connection.release(true);
    throw error;
  }
  return () => {
    if (released) return;
    released = true;
    // Destroy instead of returning a session with a held lock to the pool.
    connection.release(true);
  };
}
