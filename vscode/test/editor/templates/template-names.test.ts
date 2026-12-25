import assert from "node:assert/strict";
import test from "node:test";

import { templateNames } from "../../../src/editor/templates/template-names.ts";

function check(source: string, names: string[]) {
  const result = templateNames(source);
  assert.deepEqual(
    result.map((entry) => entry.name),
    names,
  );
  for (const { start, end, name } of result)
    assert.equal(source.slice(start, end), name);
}

test("find reads in expressions, excluding helpers, labels, attributes and tests", () => {
  check(
    `"{{ foo.bar[idx] | default(fallback, boolean=True) if ready is not defined else call(arg=other) }}"`,
    ["foo", "idx", "fallback", "ready", "other"],
  );
  check(`{{ x == y and z is equalto(limit) or not flag }}`, [
    "x",
    "y",
    "z",
    "limit",
    "flag",
  ]);
  check(`{{ 1.0e-3 + 0xff + 0b110 + 0o55 + amount }}`, ["amount"]);
  check(`{{ {'a': x, key: y}}}`, ["x", "key", "y"]);
});

test("return original offsets across YAML escapes, Unicode and literal text", () => {
  check(`'👻 {{ ''quoted }}'' ~ café }} {{ café }}'`, ["café", "café"]);
  check(String.raw`"{{ \"quoted\" ~ foo }}"`, ["foo"]);
  check(
    `>- # {{ ignored }}\r\n  {% if ready %}{{ value }}{% elif other %}{{ item }}{% endif %}`,
    ["ready", "value", "other", "item"],
  );
  check(`|\n  plain {# {{ ignored }} #} {{ 'it\\'s' ~ visible }}`, ["visible"]);
});

test("skip ambiguous templates and scalars with local bindings", () => {
  for (const source of [
    "{{ first }} {% set first = second %}",
    "{% for item in values %}{{ item }}{% endfor %}",
    "{% raw %}{{ value }}{% endraw %}",
    "{% macro fn(x) %}{{ x }}{% endmacro %}",
    String.raw`"{{ na\u006de }}"`,
    "{{ unfinished",
    "{{ 'unterminated }}",
    "{{ value }} {#",
  ])
    check(source, []);
});
