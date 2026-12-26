import assert from "node:assert/strict";
import test from "node:test";

import { writerSince } from "../../../src/editor/drafts/written.ts";

test("a writer counts only for a change that was all theirs", () => {
  const item = { written: { by: "agent" as const, since: ["b", "a"] } };
  assert.equal(writerSince(item, "a"), "agent");
  assert.equal(writerSince(item, undefined, "b"), "agent");
  assert.equal(writerSince(item, "c"), undefined);
  assert.equal(writerSince(item, ""), undefined);
  assert.equal(writerSince(item), undefined);
});

test("an older Spook, or one that says something else, names nobody", () => {
  for (const written of [
    undefined,
    null,
    "agent",
    { by: "agent" },
    { by: "somebody", since: ["a"] },
    { by: "agent", since: "a" },
  ])
    assert.equal(writerSince({ written } as never, "a"), undefined);
});
