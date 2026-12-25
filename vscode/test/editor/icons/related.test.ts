import assert from "node:assert/strict";
import test from "node:test";

import { relatedIcons } from "../../../src/editor/icons/related.ts";

const catalog = [
  "mdi:message-text",
  "mdi:message-text-outline",
  "mdi:message-text-lock",
  "mdi:message-text-lock-outline",
  "mdi:message-textured",
  "mdi:message",
  "custom:message-text-off",
  "mdi:email",
].map((id) => ({ id, keywords: ["message-text"] }));

test("suggest only the base and direct variants in the same set", () => {
  assert.deepEqual(relatedIcons(catalog, "mdi:message-text"), [
    catalog[5],
    catalog[1],
    catalog[2],
  ]);
  assert.deepEqual(relatedIcons(catalog, "mdi:message-text", 1), [catalog[5]]);
});

test("preserve the chosen alias without changing the catalog", () => {
  assert.deepEqual(relatedIcons(catalog, "hass:message-text-outline"), [
    { id: "hass:message-text", keywords: ["message-text"] },
  ]);
  assert.equal(catalog[0].id, "mdi:message-text");
});

test("leave unrelated and incomplete icons alone", () => {
  for (const id of ["mdi:email", "mdi:mess", "mdi:", "my-set:message-text"])
    assert.deepEqual(relatedIcons(catalog, id), []);
});
