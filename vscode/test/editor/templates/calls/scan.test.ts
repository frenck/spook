import assert from "node:assert/strict";
import test from "node:test";

import { scanCalls } from "../../../../src/editor/templates/calls/scan.ts";

function calls(source: string) {
  return scanCalls(source).map(({ name, kind, start, end, args }) => {
    assert.equal(source.slice(start, end), name);
    return [
      kind,
      name,
      ...args.map((arg) => {
        const text = source.slice(arg.start, arg.end);
        if (arg.name) assert.equal(text, arg.name);
        return arg.name ? text + "=" : text;
      }),
    ];
  });
}

test("preserve decoded offsets through nested calls, keyword names and collection commas", () => {
  const text = `👻 {{ outer (
  inner(1, 'a, b'), [1,2], {'key':(0,1)}, a == b,
  flag = true, next=foo(x = 3),) }}`;
  assert.deepEqual(calls(text), [
    [
      "function",
      "outer",
      "inner(1, 'a, b')",
      "[1,2]",
      "{'key':(0,1)}",
      "a == b",
      "flag=",
      "next=",
    ],
    ["function", "inner", "1", "'a, b'"],
    ["function", "foo", "x="],
  ]);
  assert.equal(scanCalls(text)[0].start, text.indexOf("outer"));
});

test("distinguish functions, filters and tests across expressions and control flow", () => {
  const text = `{%- if (item is not match('x', ignorecase=true)) -%}
    {{- states('light.test') | default('x') | lower -}}
    {% elif n is divisibleby(2) and (value is defined) %}
    {% do helper() %}{% endif %}`;
  assert.deepEqual(calls(text), [
    ["test", "match", "'x'", "ignorecase="],
    ["function", "states", "'light.test'"],
    ["filter", "default", "'x'"],
    ["test", "divisibleby", "2"],
    ["function", "helper"],
  ]);
});

test("skip comments, raw regions, strings, attribute calls and argument expansions", () => {
  const text = String.raw`outside() {# {{ fake() }} #}
    {%- raw -%}{{ invalid( }} {% endraw %}
    {{ obj . method("}} fake()", ok('it\'s, fine')) }}
    {{ other(**kw) }} {{ x | map(*args) }} {{ name | custom.filter(1) }}
    {{ end("}}", "fake(\"x\")", x * 2) }}`;
  assert.deepEqual(calls(text), [
    ["function", "ok", String.raw`'it\'s, fine'`],
    ["function", "end", '"}}"', String.raw`"fake(\"x\")"`, "x * 2"],
  ]);
});

test("decline ambiguous or incomplete calls and locally shadowed functions", () => {
  for (const text of [
    "{{ helper(",
    "{{ helper()",
    "{{ helper('unterminated) }}",
    "{{ helper([a,b}) }}",
    "{{ helper(, x) }}",
    "{{ helper(x,, y) }}",
    "{{ helper(key=) }}",
    "{{ helper(key=1 +) }}",
    "{% set helper = local %}{{ helper() }}",
    "{% for helper in items %}{{ helper() }}{% endfor %}",
    "{% macro helper(a) %}{{ helper() }}{% endmacro %}",
    "{% from 'file' import helper %}{{ helper() }}",
    "{% raw %}{{ helper() }}",
    "{# {{ helper() }}",
  ])
    assert.deepEqual(scanCalls(text), [], text);
});

test("keep repeated keywords and misplaced positional arguments for the binding checker", () => {
  assert.deepEqual(calls("{{ helper(key=1, key=2, x == y) }}"), [
    ["function", "helper", "key=", "key=", "x == y"],
  ]);
  assert.deepEqual(calls("{{ x is in([1, 2]) }} {{ x is not none() }}"), [
    ["test", "in", "[1, 2]"],
    ["test", "none"],
  ]);
});
