import assert from "node:assert/strict";
import test from "node:test";

import type { RenderOutcome } from "../../../../src/editor/templates/answer.ts";
import { macroDefinitions } from "../../../../src/editor/templates/macros/definitions.ts";
import {
  asked,
  errorLine,
  forgotQuotes,
  oneValue,
  severalValues,
  tryTemplate,
  tryText,
  type Values,
} from "../../../../src/editor/templates/macros/try-macro.ts";

const mark = "spook-1:";

function values(given: Record<string, string>, more = {}): Values {
  return { arguments: new Map(Object.entries(given)), ...more };
}

function call(source: string, given: Values) {
  const [macro] = macroDefinitions(source);
  const lines = tryTemplate(source, macro, given, mark).split("\n");
  assert.ok(lines.join("\n").startsWith(source + "\n"));
  return lines.at(-2);
}

function told(source: string, output: RenderOutcome, given = values({})) {
  const [macro] = macroDefinitions(source);
  return tryText({
    home: "Home",
    source,
    file: "tools.jinja",
    macro,
    values: given,
    output,
    mark,
  }).split("\n\n");
}

const greet = "{% macro greet(name, mark='.') %}Hi {{ name }}{% endmacro %}";

test("calls the macro in the text on the screen, by name", () => {
  assert.equal(call(greet, values({ name: "'you'" })), "greet(name='you')");
});

test("more values go behind the others, which then all need a place", () => {
  assert.equal(
    call(greet, values({ name: "1" }, { positions: "2, 3", names: "a=4" })),
    "greet(1, '.', 2, 3, a=4)",
  );
});

test("a macro that hands back a value is called as a function", () => {
  const source =
    "{% macro _twice(x, returns) %}{% do returns(x * 2) %}{% endmacro %}";
  const [macro] = macroDefinitions(source);
  assert.deepEqual(
    asked(macro).map(({ name }) => name),
    ["x"],
  );
  assert.equal(call(source, values({ x: "2" })), "(_twice | as_function)(x=2)");
});

test("shows what it prints as it is, with its spaces and line breaks", () => {
  const text = '\n  Hi "you" \n\n';
  const result = "from the rest of the file\n" + mark + JSON.stringify(text);
  const shown = told(greet, { result });
  assert.equal(shown[0], "greet() · Home");
  assert.equal(shown[1], "14 characters · 4 lines");
  assert.ok(shown.slice(2).join("\n\n").endsWith(text));
});

test("nothing, only spaces and a value are different answers", () => {
  const result = (value: unknown) => ({ result: mark + JSON.stringify(value) });
  assert.equal(told(greet, result(""))[1], "It prints nothing.");
  assert.match(told(greet, result("  \n"))[1], /^It prints only spaces/);
  assert.deepEqual(told(greet, result([1])).slice(1), [
    "It hands back this value.",
    "[\n  1\n]",
  ]);
});

test("says that an import is the one Home Assistant loaded", () => {
  const source = "{% from 'other.jinja' import a %}" + greet;
  assert.match(told(source, { result: mark + '"x"' })[1], /loaded/);
});

const broken = `{% macro other(y) %}{{ y }}{% endmacro %}
{% macro one(x) %}
  {{ x }}
  {{ y }}
  {{ x | nofilter }}
{% endmacro %}
{% macro two(x) %}{{ y }}{% endmacro %}`;
const [, one] = macroDefinitions(broken);

test("finds the line of an error by the name Home Assistant says", () => {
  assert.equal(errorLine(broken, one, "UndefinedError: 'y' is undefined"), 4);
  assert.equal(
    errorLine(
      broken,
      one,
      "TemplateAssertionError: No filter named 'nofilter'.",
    ),
    5,
  );
  assert.equal(
    errorLine(
      "{% import 'nope.jinja' as a %}\n" + greet,
      one,
      "TemplateNotFound: nope.jinja",
    ),
    1,
  );
});

test("does not guess a line when more than one can be it", () => {
  assert.equal(
    errorLine(broken, one, "UndefinedError: 'x' is undefined"),
    undefined,
  );
  const shown = told(greet, { error: "TypeError: can only concatenate" });
  assert.equal(shown[1], "TypeError: can only concatenate");
  assert.match(shown[2], /greet starts on line 1 of tools\.jinja/);
});

test("shows the error and the line in the file", () => {
  const source = "{# words #}\n{% macro a() %}\n  {{ nope }}\n{% endmacro %}";
  assert.deepEqual(
    told(source, { error: "UndefinedError: 'nope' is undefined" }).slice(1),
    [
      "UndefinedError: 'nope' is undefined",
      "Line 3 of tools.jinja\n{{ nope }}",
    ],
  );
});

test("knows one value from a part of a call", () => {
  for (const text of [
    "1",
    "'a, b'",
    "[1, 2]",
    "states('sensor.a')",
    "a == 1",
    "f(x=1)",
  ])
    assert.equal(oneValue(text), true, text);
  for (const text of ["", "1, 2", "a=1", "1)", "1) }} {{ (2", "'open", "(1"])
    assert.equal(oneValue(text), false, text);
});

test("knows more values and more names", () => {
  assert.equal(severalValues("1, 'a'", false), true);
  assert.equal(severalValues("1, a=2", false), false);
  assert.equal(severalValues("a=1, b=[2, 3]", true), true);
  assert.equal(severalValues("a=1, 2", true), false);
  assert.equal(severalValues("a=", true), false);
});

test("a word without quotes is likely a text", () => {
  assert.equal(forgotQuotes("hall", greet), true);
  for (const word of ["true", "none", "'hall'", "1", "greet", "now()"])
    assert.equal(forgotQuotes(word, greet), false, word);
});
