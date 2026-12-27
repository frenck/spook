import assert from "node:assert/strict";
import test from "node:test";

import { readItemList } from "../../../src/editor/workspace/item-list.ts";

const automation = { kind: "automation", id: "automation.hall", key: "123" };
const script = { kind: "script", id: "script.hall", key: "123" };
const dashboard = { kind: "dashboard", id: "my-home", key: "my-home" };

test("malformed listings and ambiguous draft identities fail closed", () => {
  for (const raw of [
    null,
    {},
    [null],
    [automation, automation],
    [automation, { ...automation, key: "another" }],
    [automation, { ...automation, id: "automation.other" }],
    [{ ...automation, key: " " }],
    [{ ...automation, key: 123 }],
    [{ ...automation, kind: "script" }],
    [{ ...automation, kind: "../automation" }],
    [{ ...automation, id: "automation../secret" }],
    [{ ...automation, id: 123 }],
    [{ ...dashboard, key: "another" }],
    ...["../other", "%2e%2e", "a\\b", "a/b", "a?b", "a#b", "", "a\0"].map(
      (id) => [{ kind: "dashboard", id, key: id }],
    ),
  ])
    assert.throws(() => readItemList(raw));
});

test("an item has its reference and its key, and nothing else of the answer", () => {
  const { items } = readItemList([
    { ...script, config: {} },
    automation,
    dashboard,
  ]);
  assert.deepEqual(items, [
    { ref: { kind: "script", id: "script.hall" }, key: "123" },
    { ref: { kind: "automation", id: "automation.hall" }, key: "123" },
    { ref: { kind: "dashboard", id: "my-home" }, key: "my-home" },
  ]);
});

test("a scene goes by its entity ID, whatever its storage key is", () => {
  const scene = { kind: "scene", id: "scene.night", key: "opaque/id" };
  assert.deepEqual(readItemList([scene]).items, [
    { ref: { kind: "scene", id: "scene.night" }, key: "opaque/id" },
  ]);
  assert.throws(() => readItemList([{ ...scene, id: "scene.../other" }]));
  assert.throws(() => readItemList([scene, { ...scene, id: "scene.other" }]));
});

test("what Home Assistant could not read is told apart from what is not there", () => {
  const { items, unreadable } = readItemList([
    { kind: "automation", unreadable: "storage_error" },
    { kind: "scene", unreadable: "not_editable" },
    script,
  ]);
  assert.deepEqual(
    items.map(({ ref }) => ref.id),
    ["script.hall"],
  );
  assert.deepEqual(
    [...unreadable],
    [
      ["automation", "storage_error"],
      ["scene", "not_editable"],
    ],
  );
  assert.throws(() => readItemList([{ kind: "other", unreadable: "broken" }]));
});
