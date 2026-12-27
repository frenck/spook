import assert from "node:assert/strict";
import test from "node:test";

import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import {
  namedTemplate,
  templateChoices,
} from "../../../../src/editor/templates/writing/named.ts";

const states = [
  { id: "binary_sensor.hall", state: "off", name: "Hallway motion" },
  { id: "sensor.attic", state: "21.5", name: "Attic temperature", unit: "°C" },
];
const data = {
  entities: async () => states,
  targets: async () => undefined,
} as unknown as HomeData;

// ¦ marks the cursor.
function read(marked: string) {
  const cursor = marked.indexOf("¦");
  return namedTemplate({ text: marked.replace("¦", "") }, cursor);
}

async function codes(marked: string) {
  const named = read(marked);
  assert.ok(named, marked);
  return (await templateChoices(data, named)).map(({ code }) => code);
}

const block = (line: string) => "x: >\n  " + line + "\n";

test("a name and a state become a check of that state", async () => {
  assert.deepEqual(await codes(block("{{ hallway motion on¦ }}")), [
    "is_state('binary_sensor.hall', 'on')",
    // The "on" is part of "motion" as well.
    "is_state('binary_sensor.hall', 'off')",
    "states('binary_sensor.hall')",
  ]);
  const inside = await codes(block("{% if true and not hallway off¦ %}"));
  assert.equal(inside[0], "is_state('binary_sensor.hall', 'off')");
  // The brace that VS Code adds, before anyone typed the percent sign.
  const unfinished = await codes(block("{% if hallway off¦}"));
  assert.equal(unfinished[0], "is_state('binary_sensor.hall', 'off')");
});

test("a sensor with a limit becomes a comparison of numbers", async () => {
  const attic = "states('sensor.attic')";
  assert.deepEqual(await codes(block("{{ attic above 25¦ }}")), [
    attic + " | float > 25",
  ]);
  assert.deepEqual(await codes(block("{{ attic between 18 and 21¦ }}")), [
    "18 < " + attic + " | float < 21",
  ]);
  assert.deepEqual(await codes(block("{{ attic¦ }}")), [
    attic,
    attic + " | float(0)",
  ]);
});

test("the quotes differ from those around the template", async () => {
  const [single] = await codes("x: '{{ hallway on¦ }}'\n");
  assert.equal(single, 'is_state("binary_sensor.hall", "on")');
  const [double] = await codes('x: "{{ hallway on¦ }}"\n');
  assert.equal(double, "is_state('binary_sensor.hall', 'on')");
});

test("a template that already says something else stays quiet", () => {
  for (const line of [
    "{{ ha¦ }}",
    "{{ states¦ }}",
    "{{ trigger id¦ }}",
    "{{ 'hallway¦ ' }}",
    "{{ states('hallway¦') }}",
    "{{ value | hallway¦ }}",
    "{{ hallway¦ + 1 }}",
    "{% set hallway = 1 %}{{ hallway¦ }}",
    "hallway motion¦",
  ])
    assert.equal(read(block(line)), undefined, line);
});

test("a macro file is a template without YAML around it", () => {
  const text = "{% macro a() %}{{ hallway }}{% endmacro %}";
  const cursor = text.indexOf(" }}");
  assert.deepEqual(
    namedTemplate({ text, jinja: true }, cursor)?.start,
    text.indexOf("hallway"),
  );
  assert.equal(namedTemplate({ text }, cursor), undefined);
});
