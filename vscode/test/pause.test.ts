import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";

import { pause } from "../src/pause.ts";

test("a pause ends in time or when it is no longer needed, and leaves nothing behind", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stopping = new AbortController();
  const { signal } = stopping;
  const listeners = () => getEventListeners(signal, "abort").length;

  const whole = pause(1000, signal);
  assert.equal(listeners(), 1);
  t.mock.timers.tick(1000);
  await whole;
  assert.equal(listeners(), 0);

  const short = pause(1000, signal);
  stopping.abort();
  await short;
  assert.equal(listeners(), 0);

  // The clock stands still, so this one can only end at once.
  await pause(1000, signal);
  assert.equal(listeners(), 0);
});
