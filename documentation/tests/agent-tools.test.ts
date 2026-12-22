import assert from "node:assert/strict";
import { test } from "node:test";

import { inlineMarkdown } from "../app/utils/agentTools.ts";

test("a link's label can hold code, with a bracket in it", () => {
  assert.deepEqual(inlineMarkdown("See [the `a[0]` value](/docs)."), [
    "See ",
    ["a", { href: "/docs" }, "the ", ["code", {}, "a[0]"], " value"],
    ".",
  ]);
});

test("a label that never ends does not hang", { timeout: 5000 }, () => {
  const text = "[" + "``".repeat(40);
  const started = performance.now();

  assert.deepEqual(inlineMarkdown(text), [text]);
  assert.ok(performance.now() - started < 1000);
});
