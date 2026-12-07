import assert from "node:assert/strict";
import { test } from "node:test";

import { entryIndex } from "../app/utils/entries.ts";

type Node = string | [string, Record<string, unknown>, ...Node[]];

const index = (...nodes: Node[]) =>
  entryIndex({ type: "minimark", value: nodes });

test("every entry is listed under its group, with the sentence below it", () => {
  const groups = index(
    ["p", {}, "The intro."],
    ["h2", { id: "triggers" }, "Triggers"],
    ["p", {}, "About triggers."],
    ["h3", { id: "cron-schedule" }, "Cron schedule"],
    ["p", {}, "Fires on a ", ["code", {}, "crontab"], " schedule."],
    ["fold", { label: "Why and how to use it" }, ["p", {}, "Steps."]],
    ["h3", { id: "watchdog" }, "Watchdog"],
    ["p", {}, "Fires when nothing happens."],
  );

  assert.deepEqual(groups, [
    {
      id: "triggers",
      title: "Triggers",
      entries: [
        {
          id: "cron-schedule",
          title: "Cron schedule",
          summary: "Fires on a crontab schedule.",
        },
        {
          id: "watchdog",
          title: "Watchdog",
          summary: "Fires when nothing happens.",
        },
      ],
    },
  ]);
});

test("only the paragraph straight under the heading is the summary", () => {
  const [group] = index(
    ["h2", { id: "actions" }, "Actions"],
    ["h3", { id: "boo" }, "Boo!"],
    ["screenshot", { name: "boo" }],
    ["p", {}, "A caption-like paragraph."],
  );

  assert.equal(group!.entries[0]!.summary, "");
});

test("a group without entries is left out", () => {
  assert.deepEqual(
    index(["h2", { id: "more" }, "More"], ["p", {}, "Just words."]),
    [],
  );
});
