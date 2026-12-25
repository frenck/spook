import assert from "node:assert/strict";
import test from "node:test";
import {
  importedTemplate,
  macroOffset,
} from "../../../src/editor/templates/imports.ts";
import { readsToTheEnd, tags } from "../../../src/editor/templates/tags.ts";

function resolve(text: string, yaml = false) {
  return importedTemplate(text.replace("|", ""), text.indexOf("|"), yaml);
}

test("literal imports resolve paths, aliases and namespace members in Jinja", () => {
  const path = "lib/units.jinja";
  const prefix = "{%- import 'lib/units.jinja' as units with context -%}";
  assert.deepEqual(resolve(prefix.replace("lib", "l|ib")), { path });
  assert.deepEqual(resolve(prefix + "{{ |units.temp(1) }}"), { path });
  assert.deepEqual(resolve(prefix + "{{ units.|temp(1) }}"), {
    path,
    macro: "temp",
  });
  assert.deepEqual(resolve(prefix + "{% set x = units.te|mp(1) %}"), {
    path,
    macro: "temp",
  });
  assert.equal(
    resolve(prefix + "{% set units = obj %}{{ units.te|mp(1) }}"),
    undefined,
  );
});

test("from imports resolve original names through aliases only within one YAML scalar", () => {
  const prefix =
    "value: >-\n  {% from 'lib.jinja' import a,\n    temp as t, lux %}\n";
  const target = { path: "lib.jinja", macro: "temp" };
  assert.deepEqual(resolve(prefix.replace("temp", "tem|p"), true), target);
  assert.deepEqual(resolve(prefix.replace("as t", "as |t"), true), target);
  assert.deepEqual(resolve(prefix + "  {{ t|() }}", true), target);
  assert.deepEqual(resolve(prefix + "  {{ lu|x() }}", true), {
    path: "lib.jinja",
    macro: "lux",
  });
  assert.equal(resolve(prefix + "other: '{{ t|() }}'", true), undefined);
  assert.deepEqual(
    resolve("value: '{% from ''lib.jinja'' import temp %}{{ te|mp() }}'", true),
    target,
  );
});

test("comments, strings, dynamic imports and unsafe paths are not definitions", () => {
  for (const name of [
    "../test.jinja",
    "/test.jinja",
    "dir//test.jinja",
    "file:test.jinja",
    "dir/../test.jinja",
    "bad\\test.jinja",
    "secret.yaml",
  ]) {
    assert.equal(resolve("{% import '|" + name + "' as f %}"), undefined);
  }
  for (const source of [
    "{# {% import 'x.jinja' as f %} #}",
    "{%- raw -%}{% import 'x.jinja' as f %}{% endraw %}",
    "{{ \"{% import 'x.jinja' as f %}\" }}",
    "{% import file as f %}",
    "{% import 'x.jinja' ~ file as f %}",
  ])
    assert.equal(resolve(source + "{{ f.te|mp(1) }}"), undefined);
});

test("macro offsets point at the declaration outside raw blocks and comments", () => {
  const text =
    "{% raw %}{% macro temp() %}{% endraw %}{# {% macro temp() %} #}\n{%- macro temp (x) -%}";
  assert.equal(macroOffset(text, "temp"), text.lastIndexOf("temp"));
  assert.equal(macroOffset(text, "other"), undefined);
});

test("a loop only takes a name for as long as it lasts", () => {
  const loop =
    "{% from 'lib.jinja' import temp %}{% for temp in xs %}{{ temp }}{% endfor %}";
  assert.equal(resolve(loop.replace("{{ temp", "{{ te|mp")), undefined);
  assert.deepEqual(resolve(loop + "{{ te|mp(3) }}"), {
    path: "lib.jinja",
    macro: "temp",
  });
});

test("of two macros with one name the last one counts", () => {
  const text =
    "{% macro a() %}1{% endmacro %}{% macro a() %}2{% endmacro %}{% macro b() %}{% endmacro %}";
  assert.equal(macroOffset(text, "a"), text.lastIndexOf("a() %}2"));
});

test("brackets that end together do not end the tag", () => {
  const read = (source: string) =>
    [...tags(source)].map(({ words }) =>
      words.map(({ value }) => value).join(" "),
    );
  assert.deepEqual(read("{{ m({'a': {'b': 1}}, n(2)) }}{{ x }}"), [
    "m ( { 'a' : { 'b' : 1 } } , n ( 2 ) )",
    "x",
  ]);
  assert.deepEqual(read("{% set a = {'b': {'c': 1}} %}{{ {'a': {}}}}"), [
    "set a = { 'b' : { 'c' : 1 } }",
    "{ 'a' : { } }",
  ]);
  // Halfway typing, the tags behind it are still there.
  for (const half of ["{{ m( }}", "{{ m([) }}", "{{ m) }}"])
    for (const rest of ["{{ x }}", "it's {{ x }}", "{% if x %}"]) {
      const words = read(half + rest);
      assert.equal(words.length, 2, half + rest);
      assert.ok(words[1].endsWith("x"), half + rest);
      assert.ok(readsToTheEnd(half + rest));
    }
  assert.equal(readsToTheEnd("{{ m('a }}"), false);
});
