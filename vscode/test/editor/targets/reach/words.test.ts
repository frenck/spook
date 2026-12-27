import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  countWords,
  kinds,
} from "../../../../src/editor/targets/reach/words.ts";

const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => "light.lamp_" + index);

test("one, more and none each have words of their own", () => {
  const words = (count: number, domain?: string, unfit?: boolean) =>
    countWords({ ids: ids(count), domain, unfit });
  assert.equal(words(1, "light"), "1 light");
  assert.equal(words(12, "light"), "12 lights");
  assert.equal(words(0, "light"), "no lights here");
  assert.equal(words(31), "31 entities");
  assert.equal(words(0), "no entities here");
  assert.equal(words(2, "made_up"), "2 entities");
  assert.equal(words(2, "constructor"), "2 entities");
  assert.equal(words(0, "light", true), "nothing here for this step");
});

// These are chosen from a table, where the scanner does not look.
test("every kind has its words in every language", () => {
  const catalogs = globSync("l10n/bundle.l10n*.json");
  assert.equal(catalogs.length, 9);
  for (const file of catalogs) {
    const catalog = JSON.parse(readFileSync(file, "utf8"));
    for (const words of Object.values(kinds))
      for (const [index, key] of words.entries()) {
        assert.ok(catalog[key], file + ": " + key);
        assert.equal(catalog[key].includes("{0}"), index < 2, key);
      }
  }
});
