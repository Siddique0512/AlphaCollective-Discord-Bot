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
    const result = await connection.query(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
      [`alphacollective:gateway:${applicationId}`],
    );
    if (!result.rows[0]?.locked) throw new Error("Another AlphaCollective bot instance is already running against this database.");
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
