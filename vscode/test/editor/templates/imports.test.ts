import assert from "node:assert/strict";
import test from "node:test";
import {
  importedTemplate,
  macroOffset,
} from "../../../src/editor/templates/imports.ts";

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
