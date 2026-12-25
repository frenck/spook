import assert from "node:assert/strict";
import test from "node:test";

import { tagPosition } from "../../../../src/editor/configuration/authoring/tag-position.ts";

function position(example: string) {
  return tagPosition(example.replace("¦", ""), example.indexOf("¦"));
}

test("complete a tag without an argument at root, list and mapping values", () => {
  for (const example of [
    "!¦",
    "- !inc¦",
    "foo: !¦ # comment",
    "foo: !include_dir_¦\nbar: 42",
    "items: [!inc¦, other]",
    "nested:\n  - value: !s¦\n",
  ]) {
    assert.deepEqual(
      position(example),
      {
        start: example.indexOf("!"),
        end: example.indexOf("¦"),
        hasValue: false,
      },
      example,
    );
  }
});

test("replace the whole tag while preserving existing arguments", () => {
  for (const example of [
    "# 👻\r\nfoo: !inc¦lude file.yaml",
    "- !¦include 'other file.yaml' # comment",
    "!include¦ ''",
    "foo: !incl¦ude\n  another.yaml",
    "foo: {bar: !in¦clude file.yaml}",
  ]) {
    const start = example.indexOf("!");
    assert.deepEqual(
      position(example),
      { start, end: start + "!include".length, hasValue: true },
      example,
    );
  }
});

test("skip keys, comments, quoted or embedded text, collections and unrelated tags", () => {
  for (const example of [
    "!inc¦ key: value",
    "- !inc¦ key: value",
    "? [!inc¦ key]\n: value",
    "{!inc¦}",
    "a: # !inc¦",
    "a: '!inc¦'",
    'a: "foo !inc¦"',
    "a: |\n  !inc¦",
    "a: >-\n  !inc¦",
    "a: plain !inc¦",
    "a: !inc¦\n  nested: true",
    "a: !!str¦",
    "a: !inc¦-tag",
    "a: !include ¦",
    "a: ¦!include",
    "a: !include test¦.yaml",
  ])
    assert.equal(position(example), undefined, example);
});
