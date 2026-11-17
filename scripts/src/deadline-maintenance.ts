const maximumTimerDelayMs = 2_000_000_000;

export type DeadlineTimer = (callback: () => void, delayMs: number) => () => void;

export type DeadlineMaintenanceOptions = {
  runDue: () => Promise<number | void>;
  nextDeadline: () => Promise<Date | undefined>;
  onError: (error: unknown) => void;
  retryAfterMs?: number;
  pollEveryMs?: number;
  now?: () => number;
  timer?: DeadlineTimer;
};

const scheduleTimer: DeadlineTimer = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
};

/**
 * Schedules database maintenance only for actual deadlines, startup recovery,
 * explicit state changes, or an error retry. It does not poll while idle.
 */
export function startDeadlineMaintenance(options: DeadlineMaintenanceOptions) {
  const now = options.now ?? Date.now;
  const timer = options.timer ?? scheduleTimer;
  const retryAfterMs = options.retryAfterMs ?? 60_000;
  let cancelTimer: (() => void) | undefined;
  let running = false;
  let rerun = false;
  let stopped = false;

  const schedule = (delayMs: number | undefined) => {
    cancelTimer?.();
    cancelTimer = undefined;
    if (stopped || delayMs === undefined) return;
    cancelTimer = timer(() => {
      cancelTimer = undefined;
      void run();
    }, Math.min(maximumTimerDelayMs, Math.max(0, delayMs)));
  };

  const run = async () => {
    if (stopped) return;
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    let retryDelay: number | undefined;
    try {
      retryDelay = await options.runDue() ?? undefined;
    } catch (error) {
      options.onError(error);
      retryDelay = retryAfterMs;
    }

    try {
      const deadline = await options.nextDeadline();
      let deadlineDelay = deadline
        ? Math.max(0, deadline.getTime() - now())
        : undefined;
      if (options.pollEveryMs !== undefined) {
        deadlineDelay = Math.min(
          deadlineDelay ?? Number.POSITIVE_INFINITY,
          options.pollEveryMs,
        );
      }
      if (retryDelay !== undefined) {
        // A failed, already-due operation retries after a backoff rather than
        // creating a hot loop against the database.
        if (deadlineDelay === 0) deadlineDelay = undefined;
        deadlineDelay = Math.min(deadlineDelay ?? Number.POSITIVE_INFINITY, retryDelay);
      }
      if (rerun) {
        rerun = false;
        deadlineDelay = 0;
      }
      schedule(deadlineDelay);
    } catch (error) {
      options.onError(error);
      schedule(retryAfterMs);
    } finally {
      running = false;
    }
  };

  schedule(0);
  return {
    wake() {
      if (stopped) return;
      if (running) {
        rerun = true;
        return;
      }
      schedule(0);
    },
    stop() {
      stopped = true;
      cancelTimer?.();
      cancelTimer = undefined;
    },
  };
}
