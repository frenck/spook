import assert from "node:assert/strict";
import test from "node:test";

import {
  blockAt,
  templateBlocks,
} from "../../../../src/editor/templates/writing/blocks.ts";

const names = (source: string) =>
  templateBlocks(source).map((tags) => tags.map(({ name }) => name).join(" "));

// ¦ marks the cursor.
function at(marked: string) {
  const found = blockAt(marked.replace("¦", ""), marked.indexOf("¦"));
  return found && found.tags.map(({ name }) => name)[found.index];
}

test("tags that belong together are one block", () => {
  assert.deepEqual(
    names(
      "{% if a %}{% for b in c %}{% else %}{% endfor %}{% elif d %}{% else %}{% endif %}",
    ),
    ["for else endfor", "if elif else endif"],
  );
  assert.deepEqual(
    names("{%- macro a(b) -%}{% set c %}x{% endset %}{%- endmacro -%}"),
    ["set endset", "macro endmacro"],
  );
});

test("a set with a value, a comment and raw text open nothing", () => {
  assert.deepEqual(names("{% set a = 1 %}{# {% if b %} #}{% endif %}"), []);
  assert.deepEqual(names("{% raw %}{% if a %}{% endif %}{% endraw %}"), [
    "raw endraw",
  ]);
  assert.deepEqual(names("{{ '{% if a %}' }}{% endif %}"), []);
});

test("an unfinished block inside another one does not break the outer one", () => {
  assert.deepEqual(names("{% if a %}{% for b in c %}{% else %}{% endif %}"), [
    "if endif",
  ]);
  assert.deepEqual(names("{% if a %}{% endfor %}{% endif %}"), ["if endif"]);
});

test("the braces and the name select a block, its condition does not", () => {
  for (const [marked, name] of [
    ["{¦% if a %}x{% endif %}", "if"],
    ["{% if¦ a %}x{% endif %}", "if"],
    ["{% if a %}¦x{% endif %}", "if"],
    ["{% if a %}x{% end¦if %}", "endif"],
    ["{% if a¦ or b %}x{% endif %}", undefined],
    ["{% if a %}x¦y{% endif %}", undefined],
  ] as const)
    assert.equal(at(marked), name, marked);
});

test("a quote behind a backslash does not end a text", () => {
  const source = String.raw`{% if a == 'it\'s' or b == "\"" %}x{% else %}y{% endif %}`;
  assert.deepEqual(names(source), ["if else endif"]);
});
