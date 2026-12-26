import assert from "node:assert/strict";
import { test } from "node:test";

import { agentToolGroups, inlineMarkdown } from "../app/utils/agentTools.ts";

test("a link's label can hold code, with a bracket in it", () => {
  assert.deepEqual(inlineMarkdown("See [the `a[0]` value](/docs)."), [
    "See ",
    ["a", { href: "/docs" }, "the ", ["code", {}, "a[0]"], " value"],
    ".",
  ]);
});

test("the text to search in is a link's label, without its code marks", () => {
  const sentences = {
    tools: { look: { description: "See [the `a[0]` value](/docs)." } },
  };
  const [group] = agentToolGroups(
    {
      groups: ["home"],
      tools: [
        {
          name: "look",
          group: "home",
          kind: "looks",
          asks_first: false,
          needs: null,
        },
      ],
      panel: { en: { groups: {}, tools: {} } },
    },
    sentences,
    sentences,
    "en",
  );

  assert.equal(group!.tools[0]!.text, "See the a[0] value.");
});

// Matching cannot be interrupted. This is long enough to take seconds when it
// goes wrong, and short enough to still end.
test("a label that never ends does not hang", () => {
  const text = "[" + "``".repeat(24);
  const started = performance.now();

  assert.deepEqual(inlineMarkdown(text), [text]);
  assert.ok(performance.now() - started < 1000);
});
