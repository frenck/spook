import assert from "node:assert/strict";
import test from "node:test";

import {
  newId,
  snippetId,
} from "../../../../src/editor/configuration/ids/new-id.ts";
import { needsQuotes } from "../../../../src/editor/yaml/home-reads.ts";
import { madeId } from "./made-id.ts";

test("an ID is short, new every time, and text without quotes", () => {
  const ids = Array.from({ length: 10_000 }, newId);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) {
    assert.equal(id.replace(madeId, ""), "", id);
    assert.equal(needsQuotes(id), false, id);
  }
  // What the automation editor of Home Assistant makes is a number.
  assert.equal(needsQuotes(String(Date.now())), true);
});

test("in a snippet, VS Code fills in the last six", () => {
  const id = snippetId();
  assert.match(id, /\$RANDOM_HEX$/);
  assert.equal(id.replace("$RANDOM_HEX", "09af3c").replace(madeId, ""), "");
});
