import assert from "node:assert/strict";
import test from "node:test";

import {
  directScript,
  scriptIdentities,
} from "../../../src/editor/scripts/identities.ts";

test("script actions follow the saved key even if two entities traded names", () => {
  const scripts = scriptIdentities([
    { entity_id: "script.hall", script_key: "porch", ownership: "managed" },
    { entity_id: "script.porch", script_key: "hall", ownership: "file" },
  ]);
  assert.equal(scripts.action("script.hall"), "script.porch");
  assert.equal(scripts.entity("script.hall"), "script.porch");
});

test("script identity never guesses across missing keys, duplicates or controls", () => {
  const scripts = scriptIdentities([
    { entity_id: "script.old", ownership: "managed" },
    { entity_id: "script.first", script_key: "hall", ownership: "file" },
    { entity_id: "script.second", script_key: "hall", ownership: "managed" },
  ]);
  assert.equal(scripts.action("script.old"), undefined);
  assert.equal(scripts.action("script.first"), undefined);
  assert.equal(scripts.entity("script.hall"), undefined);
  assert.equal(directScript("script.turn_on"), false);
});
