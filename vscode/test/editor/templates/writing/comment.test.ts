import assert from "node:assert/strict";
import test from "node:test";

import {
  textBlock,
  toggleComment,
} from "../../../../src/editor/templates/writing/comment.ts";

// » and « mark the selection, ¦ a cursor.
function toggle(marked: string) {
  const text = marked.replace("¦", "»«");
  const from = text.indexOf("»");
  const to = text.indexOf("«") - 1;
  let result = text.replace(/[»«]/g, "");
  for (const edit of toggleComment(result, from, to).reverse())
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  return result;
}

function block(marked: string) {
  const lines = marked.split("\n");
  const line = lines.findIndex((text) => text.includes("¦"));
  lines[line] = lines[line].replace("¦", "");
  const found = textBlock(lines, line);
  return found && [found.first, found.last];
}

test("a line becomes a comment and back", () => {
  assert.equal(toggle("  {{ a¦ }}\n  b"), "  {# {{ a }} #}\n  b");
  assert.equal(toggle("  {# {{ a¦ }} #}\n  b"), "  {{ a }}\n  b");
  assert.equal(toggle("{#- a¦ -#}"), "a");
  assert.equal(toggle("{#¦#}"), "");
});

test("every selected line gets its own comment, empty ones do not", () => {
  assert.equal(
    toggle("  »{% if a %}\n\n    b\n  {% endif« %}"),
    "  {# {% if a %} #}\n\n    {# b #}\n  {# {% endif %} #}",
  );
});

test("a tag over several lines stays whole", () => {
  assert.equal(toggle("x\n{{ a\n  | b¦\n}}\ny"), "x\n{# {{ a\n  | b\n}} #}\ny");
  assert.equal(toggle("{# a\n  b¦ #}\nc"), "a\n  b\nc");
});

test("a line with a comment in it cannot go in another one", () => {
  assert.equal(toggle("»{# a #}\nb«"), "{# a #}\n{# b #}");
  assert.equal(toggle("{{ a }} {# b¦ #}"), "{{ a }} {# b #}");
});

test("find the text block around a line", () => {
  assert.deepEqual(block("a:\n  b: >\n    x¦\n\n      y\n  c: 1"), [2, 4]);
  assert.deepEqual(block("- a: |-  # text\n\n    x\n¦\n    y\nb: 1"), [1, 4]);
  assert.deepEqual(block("a:\n  - >\n    x¦\n  - b"), [2, 2]);
  assert.deepEqual(block("a: &one >\n  x¦"), [1, 1]);
});

test("a header and the YAML around it are not in the block", () => {
  for (const text of [
    "a: >¦\n  x",
    "a: >\n  x\nb¦: 1",
    "- a: >\n    x\n  b¦: 1",
    "a:\n  b: {{ x }}¦",
    "¦",
  ])
    assert.equal(block(text), undefined, text);
});
