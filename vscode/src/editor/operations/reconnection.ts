import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";

export type RestartOutcome =
  | "reconnected"
  | "still-starting"
  | "other-home"
  | "never-stopped"
  | "not-back"
  | "stopped-trying"
  | "cancelled";

export interface Waiting {
  // The connection that asked for the restart.
  original: Remote;
  current: () => Remote | undefined;
  // How the reconnecting really goes.
  away: () => Away | undefined;
  waiting: (away: Away | undefined, live: Remote | undefined) => void;
  signal: AbortSignal;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
  pollMs?: number;
  // How long Home Assistant gets to drop the connection once it accepted.
  stopTimeoutMs?: number;
  // How long it gets to come back after that.
  returnTimeoutMs?: number;
}

// A restart is done when the same home answers on a new connection, and has
// finished starting. The reconnect itself belongs to the session: this only
// watches for it, so a connection that quietly stayed open or a home that never
// returned are both reported instead of assumed away.
export async function waitForRestart({
  original,
  current,
  away,
  waiting,
  signal,
  sleep,
  now,
  pollMs = 1000,
  stopTimeoutMs = 120_000,
  returnTimeoutMs = 300_000,
}: Waiting): Promise<RestartOutcome> {
  // Polls until `check` has an answer. Gives up quietly at the deadline so
  // the caller decides what a timeout means in its phase.
  async function until<Answer>(
    timeoutMs: number,
    check: (live: Remote | undefined) => Answer | undefined,
  ) {
    const deadline = now() + timeoutMs;

    while (now() < deadline) {
      if (signal.aborted) return;

      const answer = check(current());
      if (answer) return answer;

      await sleep(pollMs, signal);
    }
  }

  const elsewhere = (live: Remote | undefined) =>
    live && live.home !== original.home ? "other-home" : undefined;

  // Phase one: the connection that asked for the restart goes away.
  const dropped = await until(
    stopTimeoutMs,
    (live) => elsewhere(live) ?? (live !== original ? "dropped" : undefined),
  );
  if (signal.aborted) return "cancelled";
  if (!dropped) return "never-stopped";
  if (dropped === "other-home") return dropped;

  // Phase two: the same home answers on a new connection, and is done starting.
  const returned = await until(returnTimeoutMs, (live) => {
    const lost = away();
    waiting(lost, live);
    if (!live)
      return !lost || lost.state === "stopped" ? "stopped-trying" : undefined;
    return elsewhere(live) ?? (live.starting ? undefined : "reconnected");
  });
  if (signal.aborted) return "cancelled";
  if (returned) return returned;
  return current() ? "still-starting" : "not-back";
}
