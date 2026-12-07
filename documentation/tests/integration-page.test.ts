import assert from "node:assert/strict";
import { test } from "node:test";

import { integrationPage } from "../app/utils/integration.ts";

type Node = string | [string, Record<string, unknown>, ...Node[]];

const repairs = (...nodes: Node[]) =>
  integrationPage({
    type: "minimark",
    value: [["h2", { id: "repairs" }, "Repairs"], ...nodes],
  }).chunks.flatMap((chunk) => (chunk.kind === "repairs" ? chunk.repairs : []));

test("a repair opens for everything after its first paragraph", () => {
  const [repair] = repairs(
    ["h3", { id: "gone" }, "Gone"],
    ["p", {}, "What is wrong."],
    ["p", {}, "How to fix it."],
  );

  assert.deepEqual(repair!.summary, [["p", {}, "What is wrong."]]);
  assert.deepEqual(repair!.details, [["p", {}, "How to fix it."]]);
});

test("a repair with a fold shows all of it, and folds only the fold", () => {
  const [repair] = repairs(
    ["h3", { id: "gone" }, "Gone"],
    ["p", {}, "What is wrong."],
    ["p", {}, "How to fix it."],
    ["fold", { label: "How Spook checks this" }, ["p", {}, "Spook looks."]],
  );

  assert.equal(repair!.id, "gone");
  assert.equal(repair!.summary.length, 3);
  assert.deepEqual(repair!.details, []);
});
