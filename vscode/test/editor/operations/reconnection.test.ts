import assert from "node:assert/strict";
import test from "node:test";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { waitForRestart } from "../../../src/editor/operations/reconnection.ts";
import { recordingHome } from "./fixtures.ts";

// A clock the tests move by sleeping, and a script of what the session holds.
function scene(
  script: (time: number) => Remote | undefined,
  state: (time: number) => Away["state"] = () => "reconnecting",
) {
  let time = 0;
  const waits: string[] = [];
  const controller = new AbortController();
  const wait = (original: Remote) =>
    waitForRestart({
      original,
      current: () => script(time),
      away: () =>
        script(time) ? undefined : { home: "", name: "", state: state(time) },
      waiting(away, live) {
        const step = live ? "connected" : away!.state;
        if (waits.at(-1) !== step) waits.push(step);
      },
      signal: controller.signal,
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
      pollMs: 1000,
      stopTimeoutMs: 10_000,
      returnTimeoutMs: 20_000,
    });
  return { wait, waits, controller };
}

test("a restart is done when the same home answers on a new connection", async () => {
  const { remote: before } = recordingHome();
  const { remote: after } = recordingHome();
  const { wait } = scene((time) =>
    time < 3000 ? before : time < 8000 ? undefined : after,
  );
  assert.equal(await wait(before), "reconnected");
});

test("a home is not back before it is done starting", async () => {
  const { remote: before } = recordingHome();
  const { remote: after } = recordingHome();
  const { wait, waits } = scene(
    (time) => {
      if (time < 3000) return before;
      after.starting = time < 15_000;
      return time < 8000 ? undefined : after;
    },
    (time) => (time < 5000 ? "reconnecting" : "unanswered"),
  );
  assert.equal(await wait(before), "reconnected");
  assert.equal(after.starting, false);
  assert.deepEqual(waits, ["reconnecting", "unanswered", "connected"]);
});

test("a home that keeps starting is not called back", async () => {
  const { remote: before } = recordingHome();
  const { remote: after } = recordingHome();
  after.starting = true;
  const { wait } = scene((time) => (time < 3000 ? before : after));
  assert.equal(await wait(before), "still-starting");
});

test("waiting ends when nothing tries to reconnect any more", async () => {
  const { remote } = recordingHome();
  const { wait } = scene(
    (time) => (time < 2000 ? remote : undefined),
    (time) => (time < 6000 ? "reconnecting" : "stopped"),
  );
  assert.equal(await wait(remote), "stopped-trying");
});

test("a connection that never drops is reported, not assumed restarted", async () => {
  const { remote } = recordingHome();
  assert.equal(await scene(() => remote).wait(remote), "never-stopped");
});

test("a home that never returns is reported", async () => {
  const { remote } = recordingHome();
  const { wait } = scene((time) => (time < 2000 ? remote : undefined));
  assert.equal(await wait(remote), "not-back");
});

test("another home taking over stops the wait", async () => {
  const { remote } = recordingHome();
  const { remote: other } = recordingHome(() => ({}), "https://other.example/");
  const { wait } = scene((time) => (time < 2000 ? remote : other));
  assert.equal(await wait(remote), "other-home");
});

test("another home while the connection is still up stops the wait", async () => {
  const { remote } = recordingHome();
  const { remote: other } = recordingHome(() => ({}), "https://other.example/");
  assert.equal(await scene(() => other).wait(remote), "other-home");
});

test("cancelling stops the wait", async () => {
  const { remote } = recordingHome();
  const { wait, controller } = scene(() => remote);
  controller.abort();
  assert.equal(await wait(remote), "cancelled");
});
