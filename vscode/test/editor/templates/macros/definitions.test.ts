import assert from "node:assert/strict";
import test from "node:test";

import { macroDefinitions } from "../../../../src/editor/templates/macros/definitions.ts";

test("reads the arguments of a macro with the defaults as written", () => {
  const source = `{%- macro greet(name, polite=true, words=['a, b', (1, 2)]) -%}
Hi {{ name }}
{%- endmacro -%}`;
  const [macro] = macroDefinitions(source);
  assert.equal(macro.name, "greet");
  assert.equal(source.slice(macro.start, macro.end), "greet");
  assert.deepEqual(
    macro.parameters.map(({ name, default: usual }) => [name, usual]),
    [
      ["name", undefined],
      ["polite", "true"],
      ["words", "['a, b', (1, 2)]"],
    ],
  );
  const { start, end } = macro.parameters[1];
  assert.equal(source.slice(start, end), "polite");
});

test("knows which macro takes more than it names", () => {
  const macros = macroDefinitions(`
{% macro a() %}{{ varargs | join }}{% endmacro %}
{% macro b() %}{% for k in kwargs %}{% endfor %}{% endmacro %}
{% macro c() %}{{ 'varargs' }}{% endmacro %}
{{ varargs }}`);
  assert.deepEqual(
    macros.map(({ name, varargs, kwargs }) => [name, varargs, kwargs]),
    [
      ["a", true, false],
      ["b", false, true],
      ["c", false, false],
    ],
  );
});

test("leaves out comments, raw text and a macro inside another", () => {
  const macros = macroDefinitions(`
{# {% macro old() %}{% endmacro %} #}
{% raw %}{% macro shown() %}{% endmacro %}{% endraw %}
{% macro outer() %}{% macro inner() %}{{ kwargs }}{% endmacro %}{% endmacro %}`);
  assert.deepEqual(
    macros.map(({ name, kwargs }) => [name, kwargs]),
    [["outer", false]],
  );
});

test("the last of two macros with one name is the one others get", () => {
  const macros = macroDefinitions(
    "{% macro a(x) %}{% endmacro %}{% macro a(y) %}{% endmacro %}",
  );
  assert.deepEqual(
    macros.map(({ parameters }) => parameters[0].name),
    ["y"],
  );
});
