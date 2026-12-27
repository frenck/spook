import assert from "node:assert/strict";
import test from "node:test";

import { macroUses } from "../../../../src/editor/templates/macros/uses.ts";

function uses(source: string, self?: string) {
  return macroUses(source, self).map(
    ({ path, macro, call, owner }) =>
      [owner, path + "#" + macro].filter(Boolean).join(" > ") +
      (call
        ? "(" +
          [call.positions, ...call.names, ...(call.open ? ["*"] : [])].join() +
          ")"
        : ""),
  );
}

test("follows every way to import a macro", () => {
  assert.deepEqual(uses("{% from 'a.jinja' import hi %}{{ hi(1, name=2) }}"), [
    "a.jinja#hi(1,name)",
  ]);
  assert.deepEqual(
    uses("{% from 'a.jinja' import hi as hello, bye %}{{ hello() ~ bye(1) }}"),
    ["a.jinja#hi(0)", "a.jinja#bye(1)"],
  );
  assert.deepEqual(
    uses("{% import 'a.jinja' as lib %}{{ lib.hi(lib.bye()) }}"),
    ["a.jinja#hi(1)", "a.jinja#bye(0)"],
  );
});

test("the same name from two files is two macros", () => {
  assert.deepEqual(
    uses(
      "{% from 'a.jinja' import hi %}{% from 'b.jinja' import hi as hey %}{{ hi() }}{{ hey() }}",
    ),
    ["a.jinja#hi(0)", "b.jinja#hi(0)"],
  );
});

test("does not guess a name that a template puts together", () => {
  assert.deepEqual(uses("{% from file import hi %}{{ hi() }}"), []);
  assert.deepEqual(uses("{% import 'a.jinja' as lib %}{{ lib[name]() }}"), []);
});

test("a value handed on in one go leaves open what is missing", () => {
  assert.deepEqual(
    uses("{% from 'a.jinja' import hi %}{{ hi(*list) }}{{ hi(**values) }}"),
    ["a.jinja#hi(0,*)", "a.jinja#hi(0,*)"],
  );
});

test("a comparison is a value and not a name", () => {
  assert.deepEqual(uses("{% from 'a.jinja' import hi %}{{ hi(x == 1) }}"), [
    "a.jinja#hi(1)",
  ]);
});

test("a function made of a macro is still that macro", () => {
  assert.deepEqual(
    uses(
      "{% from 'a.jinja' import _hi %}{% set hi = _hi | as_function %}{{ hi(1) }}",
    ),
    ["a.jinja#_hi(1,returns)"],
  );
  // Without a call here, nobody can tell what it gets.
  assert.deepEqual(uses("{% from 'a.jinja' import hi %}{{ list | map(hi) }}"), [
    "a.jinja#hi",
  ]);
});

test("another name in a loop, a macro or a set hides the import", () => {
  assert.deepEqual(
    uses(
      "{% from 'a.jinja' import hi %}{% for hi in x %}{{ hi() }}{% endfor %}{{ hi() }}",
    ),
    ["a.jinja#hi(0)"],
  );
  assert.deepEqual(
    uses("{% from 'a.jinja' import hi %}{% set hi = 1 %}{{ hi() }}"),
    [],
  );
});

test("macros in one file use each other", () => {
  assert.deepEqual(
    uses(
      "{% macro a() %}{{ b(1) }}{% endmacro %}{% macro b(x) %}{{ b(x) }}{% endmacro %}{{ a() }}",
      "tools.jinja",
    ),
    ["a > tools.jinja#b(1)", "b > tools.jinja#b(1)", "tools.jinja#a(0)"],
  );
});
