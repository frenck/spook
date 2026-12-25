import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  commaMove,
  listMove,
  templateMove,
} from "../../../../src/editor/yaml/new-line/value.ts";

// ¦ marks where the value starts.
function convert(marked: string, move = templateMove) {
  const start = marked.indexOf("¦");
  const text = marked.replaceAll("¦", "");
  const edit = move(text, start);
  return edit && text.slice(0, edit.start) + edit.text + text.slice(edit.end);
}

for (const [name, before, after] of [
  ["a value", "a:\n  b: ¦{{}}\n  c: 1", "a:\n  b: >\n    {{}}\n  c: 1"],
  ["a list item", "a:\n  - ¦{{}}\n  - b", "a:\n  - >\n    {{}}\n  - b"],
  ["a key in a list", "- a: ¦{{}}\n  b: 1", "- a: >\n    {{}}\n  b: 1"],
  ["a nested list", "- - ¦{{}}", "- - >\n    {{}}"],
  ["a quoted key", '"a: b": ¦{{}}', '"a: b": >\n  {{}}'],
  ["a block", "a: ¦{%}\n", "a: >\n  {%}\n"],
  ["a comment", "a: ¦{#}", "a: >\n  {#}"],
  ["Windows newlines", "a: ¦{{}}\r\nb: 1", "a: >\n  {{}}\r\nb: 1"],
  ["blank lines below", "a: ¦{{}}\n\nb: 1", "a: >\n  {{}}\n\nb: 1"],
])
  test("a template moves below its key: " + name, () => {
    assert.equal(convert(before), after);
    assert.doesNotThrow(() => parse(after));
  });

for (const [name, text] of [
  ["double quotes", 'a: "¦{{}}"'],
  ["text before it", "a: b ¦{{}}"],
  ["a block", "a: >\n  b: ¦{{}}"],
  ["a list in a block", "a: |\n  - ¦{{}}"],
  ["multiline quotes", 'a: "\n  b: ¦{{}}\n  "'],
  ["a comment", "# a: ¦{{}}"],
  ["a flow list", "a: [¦{{}}]"],
  ["a multiline flow mapping", "a: {\n  b: ¦{{}}\n  }"],
  ["no key", "a:\n  ¦{{}}"],
  ["a mapping below", "a: ¦{{}}\n  b: 1"],
  ["a deeper comment below", "a: ¦{{}}\n  # note\nb: 1"],
  ["one bracket", "a: ¦{}"],
])
  test("a template stays where it is: " + name, () => {
    assert.equal(convert(text), undefined);
  });

for (const [name, before, after] of [
  ["a target", "a:\n  entity_id: ¦-\nb: 1", "a:\n  entity_id:\n    -\nb: 1"],
  ["a key in a list", "- to: ¦-\n  b: 1", "- to:\n    -\n  b: 1"],
  ["extra spaces", "to:   ¦-", "to:\n  -"],
  ["an item typed fast", "to: ¦- on\nb: 1", "to:\n  - on\nb: 1"],
  ["any key, after a space", "message: ¦- ", "message:\n  - "],
  ["Windows newlines", "to: ¦- \r\nb: 1", "to:\n  - \r\nb: 1"],
])
  test("a list moves below its key: " + name, () => {
    assert.equal(convert(before, listMove), after);
    assert.doesNotThrow(() => parse(after));
  });

for (const [name, text] of [
  ["a key that may take a number", "offset: ¦-"],
  ["a negative number", "to: ¦-5"],
  ["a list in a list", "- ¦- "],
  ["a block", "a: |\n  to: ¦- "],
  ["a flow mapping", "a: {\n  to: ¦-\n  }"],
  ["a comment", "# to: ¦- "],
  ["no space behind the key", "to:¦- "],
  ["a deeper list below", "to: ¦- \n  - b"],
  ["a list below the key", "to: ¦- \n- b"],
])
  test("a dash stays where it is: " + name, () => {
    assert.equal(convert(text, listMove), undefined);
  });

for (const [name, before, after] of [
  ["a value", "to: ¦home,\nb: 1", "to:\n  - home\n  - \nb: 1"],
  ["quotes", 'to: ¦"on",', 'to:\n  - "on"\n  - '],
  ["words", "to: ¦partly cloudy,", "to:\n  - partly cloudy\n  - "],
  ["typed fast", "to: ¦home, aw", "to:\n  - home\n  - aw"],
  ["a key in a list", "- to: ¦a,\n  b: 1", "- to:\n    - a\n    - \n  b: 1"],
  ["an item", "to:\n  - ¦a,\n  - c", "to:\n  - a\n  - \n  - c"],
  ["an unindented item", "to:\n- ¦a,\nb: 1", "to:\n- a\n- \nb: 1"],
])
  test("a comma starts the next item: " + name, () => {
    assert.equal(convert(before, commaMove), after);
    assert.doesNotThrow(() => parse(after));
  });

for (const [name, text] of [
  ["another key", "message: ¦hi,"],
  ["an item of another key", "message:\n  - ¦hi,"],
  ["a flow list", "to: [¦home,"],
  ["quoted text", 'a: "\n  to: ¦home,\n  "'],
  ["a block", "a: |\n  to: ¦home,"],
  ["a template", "to: ¦{{ a,"],
  ["an anchor", "to: ¦&a home,"],
])
  test("a comma stays a comma: " + name, () => {
    assert.equal(convert(text, commaMove), undefined);
  });
