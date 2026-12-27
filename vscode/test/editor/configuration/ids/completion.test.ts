import assert from "node:assert/strict";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";
import { linedDocument } from "../../../document.ts";
import { fakeModule, fakeVscode } from "../../../fake-vscode.ts";
import { madeId } from "./made-id.ts";

const { languages, window } = fakeVscode({
  languages: {
    registerCompletionItemProvider(_, provider) {
      this.provider = provider;
    },
    registerHoverProvider() {},
  },
});
fakeModule("./phrase-providers.ts", { registerPhrases() {} });
const { registerAuthoring } =
  await import("../../../../src/editor/configuration/authoring/providers.ts");

async function complete(source: string, area: string, cursors = 1) {
  const offset = source.indexOf("⌖");
  const doc = linedDocument(source.replace("⌖", ""));
  window.activeTextEditor = { document: doc, selections: Array(cursors) };
  const local = {
    doc,
    source: async () => ({
      current: () => true,
      path: "a.yaml",
      data: { area: () => area },
    }),
  };
  registerAuthoring(
    local as unknown as ConfigurationFile,
    async () => undefined,
  );
  const items = await languages.provider.provideCompletionItems(
    doc,
    doc.positionAt(offset),
    {},
  );
  return (items ?? []) as any[];
}

const nameOf = ({ label }: any) => label.label ?? label;

test("an empty ID gets the one that is shown", async () => {
  for (const [source, area] of [
    ["- id: ⌖", "automation"],
    ["- id: ⌖\n  name: Movie", "scene"],
    ["- sensor:\n    - unique_id: ⌖", "template"],
  ]) {
    const [item, ...others] = await complete(source, area);
    assert.equal(item.label.replace(madeId, ""), "");
    assert.equal(item.insertText, item.label);
    assert.deepEqual(others, []);
  }
  const [first] = await complete("- id:⌖", "automation");
  assert.equal(first.insertText, " " + first.label);
  const [second] = await complete("- id:⌖", "automation");
  assert.notEqual(first.label, second.label);
});

test("several cursors do not share one ID", async () => {
  const [item] = await complete("- id: ⌖", "automation", 2);
  assert.match(item.insertText.value, /\$RANDOM_HEX$/);
});

test("the name of a trigger is not suggested an ID", async () => {
  const source = "- triggers:\n    - trigger: sun\n      id: ⌖";
  assert.deepEqual(await complete(source, "automation"), []);
});

test("the key brings an ID along", async () => {
  for (const [source, area, key] of [
    ["- alias: Hall\n  ⌖", "automation", "id"],
    ["- name: Movie\n  ⌖", "scene", "id"],
    ["- sensor:\n    - name: Hall\n      un⌖", "template", "unique_id"],
    ["mqtt:\n  - sensor:\n      state_topic: a\n      ⌖", "root", "unique_id"],
  ]) {
    const items = await complete(source, area);
    const item = items.find((item) => nameOf(item) === key);
    assert.match(
      item.insertText.value,
      new RegExp("^" + key + ": \\w+\\$RANDOM_HEX$"),
      source,
    );
    assert.equal(item.label.description, "With a new ID");
  }
});

test("the ID of a device is not made up", async () => {
  const items = await complete("light:\n  - platform: enocean\n    ⌖", "root");
  const item = items.find((item) => nameOf(item) === "id");
  assert.ok(item);
  assert.equal(item.insertText, "id: ");
});

test("what an anchor shares gets no ID of its own", async () => {
  for (const [source, area, key] of [
    ["- &a\n  name: Movie\n  ⌖", "scene", "id"],
    ["- sensor:\n    - &a\n      name: a\n      ⌖", "template", "unique_id"],
  ]) {
    const items = await complete(source, area);
    const item = items.find((item) => nameOf(item) === key);
    assert.equal(item?.insertText, key + ": ", source);
  }
  assert.deepEqual(await complete("- &a\n  name: a\n  id: ⌖", "scene"), []);
});

test("a value that is there keeps its ID", async () => {
  assert.deepEqual(await complete("- id: hall⌖", "automation"), []);
  const [item] = await complete("- id: uu⌖", "automation");
  assert.equal(item.label.replace(madeId, ""), "");
});
