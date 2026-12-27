import assert from "node:assert/strict";
import test from "node:test";

import { numberComparisons } from "../../../../src/editor/templates/writing/numbers.ts";

function written(line: string) {
  const text = "x: >\n  " + line + "\n";
  const span = { start: 5, end: text.length - 1 };
  const edits = numberComparisons({ text }, span);
  return edits
    .reverse()
    .reduce(
      (result, { start, end, text: added }) =>
        result.slice(0, start) + added + result.slice(end),
      text,
    )
    .slice(7, -1);
}

test("a state that is compared with a number becomes a number", () => {
  assert.equal(
    written("{{ states('sensor.a') > 5 and 3.5 <= states('sensor.b') }}"),
    "{{ states('sensor.a') | float > 5 and 3.5 <= states('sensor.b') | float }}",
  );
  assert.equal(
    written('{% if states("sensor.a") == 5 %}'),
    '{% if states("sensor.a") | float == 5 %}',
  );
});

test("text and numbers that are fine stay as they are", () => {
  for (const line of [
    "{{ states('sensor.a') | float > 5 }}",
    "{{ states('sensor.a')|int(0) > 5 }}",
    "{{ states('sensor.a') == '5' }}",
    "{{ 5 < states('sensor.a') | int }}",
    "{{ state_attr('sensor.a', 'b') > 5 }}",
    "states('sensor.a') > 5",
    "{{ \"states('sensor.a') > 5\" }}",
    "{# states('sensor.a') > 5 #}",
  ])
    assert.equal(written(line), line);
});

test("a state inside a larger expression stays as it is", () => {
  for (const line of [
    "{{ '1' ~ states('sensor.a') > 5 }}",
    "{{ states('sensor.a') > 5 ~ '1' }}",
    "{{ 2 * states('sensor.a') > 5 }}",
    "{{ states('sensor.a') > 5 * 60 }}",
    "{{ x == states('sensor.a') > 5 }}",
  ])
    assert.equal(written(line), line);
});

test("a comparison counts in every place where it stands on its own", () => {
  for (const [line, expected] of [
    [
      "{{ 5 < states('sensor.a') < 10 }}",
      "{{ 5 < states('sensor.a') | float < 10 }}",
    ],
    [
      "{% set warm = states('sensor.a') > 5 %}",
      "{% set warm = states('sensor.a') | float > 5 %}",
    ],
    [
      "{{ 'a' if not (states('sensor.a') > 5) else 'b' }}",
      "{{ 'a' if not (states('sensor.a') | float > 5) else 'b' }}",
    ],
    [
      "{{ states('sensor.a') > 5\n     and states('sensor.b') > 6 }}",
      "{{ states('sensor.a') | float > 5\n     and states('sensor.b') | float > 6 }}",
    ],
  ])
    assert.equal(written(line), expected);
});

test("the line above counts too", () => {
  const text = "x: >\n  {{ '1' ~\n     states('sensor.a') > 5 }}\n";
  const start = text.lastIndexOf("\n", text.length - 2) + 1;
  const span = { start, end: text.length - 1 };
  assert.deepEqual(numberComparisons({ text }, span), []);
});
