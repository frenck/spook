import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  type Form,
  rewrites,
} from "../../../../src/editor/yaml/rewrite/plan.ts";

// The cursor is at ¦. Every result has to read the same as the original.
function convert(marked: string) {
  const at = marked.indexOf("¦");
  const text = marked.replace("¦", "");
  const found: Partial<Record<Form, string>> = {};
  for (const { form, start, end, text: changed } of rewrites(text, at, at)) {
    const result = text.slice(0, start) + changed + text.slice(end);
    assert.deepEqual(parse(result), parse(text), form);
    found[form] = result;
  }
  return found;
}

test("a template in quotes moves to a block, and its comment stays", () => {
  const found = convert(
    `a:\n  - b: "{{ is_state('x.y', 'on') }}¦" # why\n    c: 1\n`,
  );
  // The first one is the best fit.
  assert.deepEqual(Object.keys(found), ["folded", "literal"]);
  assert.equal(
    found.folded,
    `a:\n  - b: >- # why\n      {{ is_state('x.y', 'on') }}\n    c: 1\n`,
  );
});

test("text with lines prefers |, and keeps its last line break", () => {
  const found = convert('a:¦ "one\\ntwo\\n"\nb: 1\n');
  assert.deepEqual(Object.keys(found), ["literal", "folded"]);
  assert.equal(found.literal, "a: |\n  one\n  two\nb: 1\n");
  assert.equal(found.folded, "a: >\n  one\n\n  two\nb: 1\n");
  assert.equal(convert('a: "one\\ntwo\\n¦"').literal, "a: |\n  one\n  two\n");
});

test("a long text wraps, also without quotes, in a list or below its key", () => {
  const words = "it is a long text ".repeat(6).trim();
  const list = convert(`l:\n  - '${words}¦'\n  - b\n`).folded;
  assert.match(list!, /^l:\n {2}- >-\n {4}it is/);
  assert.ok(list!.split("\n").every((line) => line.length <= 80));
  assert.equal(
    convert(`l:\n  a: ${words}¦\n`).folded?.slice(0, 9),
    "l:\n  a: >",
  );
  assert.match(convert(`a:\n  "${words}¦"\n`).folded!, /^a: >-\n {2}it is/);
});

test("a block goes back to quotes", () => {
  assert.equal(
    convert("a: >- # why\n  hello\n  the¦re\n\nb: 1\n").quoted,
    'a: "hello there" # why\n\nb: 1\n',
  );
  assert.equal(convert('a: >-\n  {{ "x" }}¦\n').quoted, `a: '{{ "x" }}'\n`);
  assert.equal(convert("a: |\n  one\n  two¦").quoted, 'a: "one\\ntwo\\n"');
  assert.deepEqual(convert("a: |¦\n" + "  some words\n".repeat(30)), {});
});

test("brackets become lines, all the way down", () => {
  assert.equal(
    convert('a¦: {b: 1, c: [x, {d: 2, e: on}], f: {}, g, "h": } # why\nz: 1')
      .lines,
    'a: # why\n  b: 1\n  c:\n    - x\n    - d: 2\n      e: on\n  f: {}\n  g:\n  "h":\nz: 1',
  );
  assert.equal(
    convert("l:\n  - [a, [b,¦ c]]\n  - 1\n").lines,
    "l:\n  - - a\n    - - b\n      - c\n  - 1\n",
  );
  assert.equal(
    convert("a: &x [\n    1,¦\n    2\n  ]\nb: *x\n").lines,
    "a: &x\n  - 1\n  - 2\nb: *x\n",
  );
  assert.equal(
    convert("q: &q\n  z: 1\na: {b: 1,¦ <<: *q}").lines,
    "q: &q\n  z: 1\na:\n  b: 1\n  <<: *q",
  );
  assert.equal(convert("{a: 1¦}").lines, "a: 1");
  assert.equal(
    convert("a: [!secret b, c¦]\n").lines,
    "a:\n  - !secret b\n  - c\n",
  );
});

test("leave alone what would change or has no better form", () => {
  for (const text of [
    'a: "on¦"',
    "a: on¦",
    "a: 2024-01-01 12:00:00¦",
    "a: ¦[]",
    // Spaces at the start or end of a line do not survive.
    'a: "¦ {{ x }}"',
    'a: "one \\ntwo¦"',
    'a: "one\\u0007\\ntwo¦"',
    // A comment inside has no place to go.
    "a: [b, # why\n  c¦]",
    "a: [b, c¦\n  # why\n  ]",
    `a: !secret "${"long ".repeat(20)}¦x"`,
    // Not valid YAML to begin with.
    "a: [b, c¦]\nd: {{ x }}",
    "a:\n  b:¦\n    - [c]",
  ])
    assert.deepEqual(Object.keys(convertAnyway(text)), [], text);
});

function convertAnyway(marked: string) {
  const at = marked.indexOf("¦");
  return rewrites(marked.replace("¦", ""), at, at);
}

test("a selection that covers more than the value has no conversion", () => {
  assert.deepEqual(rewrites("a: [1]\nb: [2]\n", 0, 12), []);
});
