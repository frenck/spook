import assert from "node:assert/strict";
import test from "node:test";

import {
  configurationTag,
  tagChoices,
} from "../../../../src/editor/configuration/authoring/configuration-tag.ts";
import { documentationUrl } from "../../../../src/editor/home/documentation.ts";

const names = [
  "!include",
  "!include_dir_list",
  "!include_dir_merge_list",
  "!include_dir_named",
  "!include_dir_merge_named",
  "!secret",
  "!env_var",
  "!input",
];
test("completion shares hover descriptions and reserves !input for blueprints", () => {
  assert.deepEqual(
    tagChoices(false).map((choice) => choice.name),
    names.filter((name) => name !== "!input"),
  );
  const choices = tagChoices(true);
  assert.deepEqual(
    choices.map((choice) => choice.name),
    names,
  );
  for (const choice of choices) {
    const card = configurationTag(choice.name + " argument", 0)!.card;
    assert.deepEqual(choice, {
      name: card.title,
      title: card.value,
      description: card.description,
      docs: card.docs,
    });
  }
});

test("hover only the tag, with static Home Assistant documentation and no argument text", () => {
  for (const tag of names) {
    const text = `# 👻\r\nvalue: ${tag} "private_name private_value" # private_comment\r\n`;
    const start = text.indexOf(tag);
    const end = start + tag.length;
    const hover = configurationTag(text, start);
    assert.ok(hover, tag);
    assert.equal(hover.start, start);
    assert.equal(hover.end, end);
    assert.equal(hover.card.title, tag);
    assert.ok(hover.card.description);
    assert.match(
      documentationUrl(hover.card.docs)!,
      /^https:\/\/www\.home-assistant\.io\/docs\//,
    );
    assert.doesNotMatch(JSON.stringify(hover), /private/);
    assert.deepEqual(configurationTag(text, end - 1), hover);
    for (const offset of [
      start - 1,
      end,
      text.indexOf("private_name"),
      text.indexOf("private_value"),
    ])
      assert.equal(configurationTag(text, offset), undefined);
  }
});

test("use token offsets in document roots, sequences, flow mappings and unfinished values", () => {
  for (const text of [
    "!include file.yaml",
    "--- !include file.yaml\n",
    "files:\n  - &a !include file.yaml",
    "files: [!include file.yaml, !include other.yaml]",
    "{files: !include 'file.yaml'}",
    "files: !include",
    "# !include\nfiles:\n  !include\n  file.yaml",
  ]) {
    const start = text.lastIndexOf("!include");
    const result = configurationTag(text, start + 3);
    assert.ok(result, text);
    assert.equal(result.start, start);
    assert.equal(text.slice(result.start, result.end), "!include");
  }
});

test("ignore tag lookalikes in comments, plain text, quoted and block scalars, and mapping keys", () => {
  for (const text of [
    "# !secret private",
    "key: !input field # !secret private",
    "key: prefix !secret private",
    'key: "!secret private"',
    "key: '!secret private'",
    "key: |\n  !secret private",
    "key: >\n  !secret private",
    "!secret private: value",
    "key: !secret_suffix private",
    "key: !!secret private",
  ])
    assert.equal(
      configurationTag(text, text.indexOf("!secret") + 2),
      undefined,
      text,
    );
});
