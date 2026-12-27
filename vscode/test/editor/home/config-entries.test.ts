import assert from "node:assert/strict";
import test from "node:test";

import { configEntries } from "../../../src/editor/home/config-entries.ts";

test("every entry keeps its ID, and its title when that is safe to show", () => {
  const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467} Calendar";
  const entry = (entry_id: string, title: string) => ({
    entry_id,
    title,
    domain: "local_calendar",
  });
  const found = configEntries([
    entry("plain", "Calendar"),
    entry("joined", family),
    entry("reversed", "Cal\u202eendar"),
    entry("lines", "Cal\nendar"),
    entry("not an id", "Calendar"),
  ]);
  assert.deepEqual(
    found.map(({ id, title }) => [id, title]),
    [
      ["plain", "Calendar"],
      ["joined", family],
      ["reversed", ""],
      ["lines", ""],
    ],
  );
});
