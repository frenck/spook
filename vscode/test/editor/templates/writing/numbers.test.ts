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
