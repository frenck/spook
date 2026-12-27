import assert from "node:assert/strict";
import test from "node:test";

import { parseDraft } from "../../../src/editor/drafts/draft.ts";
import { entityAt, entryEdit } from "../../../src/editor/scenes/entry.ts";
import { fakeDocument } from "../../document.ts";

const page = (text: string) => fakeDocument(text);

function edited(text: string, id: string, value: Record<string, unknown>) {
  const edit = entryEdit(page(text), id, value);
  assert.ok(edit);
  return text.slice(0, edit.start) + edit.text + text.slice(edit.end);
}

const scene = `# The evening
name: Evening
entities:
  # Not too bright
  light.hall:
    state: "on"
    brightness: 90 # half

  light.desk: "off" # for work
  switch.plug: "on"
`;

test("only the lines of that one entity change", () => {
  assert.equal(
    edited(scene, "light.hall", { state: "on", brightness: 200 }),
    scene.replace("brightness: 90", "brightness: 200"),
  );
  assert.equal(
    edited(scene, "light.desk", { state: "on", brightness: 12 }),
    scene.replace(
      'light.desk: "off"',
      'light.desk:\n    state: "on"\n    brightness: 12',
    ),
  );
});

test("Windows line ends stay", () => {
  const text = scene.replaceAll("\n", "\r\n");
  const next = edited(text, "light.desk", { state: "on" });
  assert.doesNotMatch(next, /[^\r]\n/);
});

test("a scene on one line is written again, with the same in it", () => {
  const text =
    'name: Evening\nentities: {light.hall: "on", light.desk: "on"}\n';
  assert.deepEqual(
    parseDraft(edited(text, "light.desk", { state: "off" }), "scene").entities,
    { "light.hall": "on", "light.desk": { state: "off" } },
  );
});

test("an entity is found from its name and everything below it", () => {
  const at = (part: string) => entityAt(page(scene), scene.indexOf(part));
  assert.equal(at("light.hall"), "light.hall");
  assert.equal(at("brightness"), "light.hall");
  assert.equal(at('"off"'), "light.desk");
  assert.equal(at("name: Evening"), undefined);
  assert.equal(at("# The evening"), undefined);
});
