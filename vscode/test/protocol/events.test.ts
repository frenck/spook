import assert from "node:assert/strict";
import test from "node:test";

import type { EditorClient } from "../../src/protocol/client.ts";
import { listenTo } from "../../src/protocol/events.ts";

type Listener = Parameters<EditorClient["subscribe"]>[2];

test("one refused event leaves the others, and nothing is heard after stopping", async () => {
  const listeners = new Map<unknown, Listener>();
  const ended: unknown[] = [];
  const subscribe: EditorClient["subscribe"] = async (
    _type,
    { event_type },
    listener,
  ) => {
    if (event_type === "refused") throw new Error("Unauthorized");
    listeners.set(event_type, listener);
    return () => ended.push(event_type);
  };

  const heard: unknown[] = [];
  const stop = listenTo({ subscribe }, ["refused", "one", "two"], (...args) =>
    heard.push(args),
  );
  listeners.get("two")?.({ data: 2 });
  assert.deepEqual(heard, [["two", { data: 2 }]]);

  stop();
  listeners.get("one")?.({ data: 1 });
  await new Promise(setImmediate);
  assert.equal(heard.length, 1);
  assert.deepEqual(ended, ["one", "two"]);
});
