import assert from "node:assert/strict";
import test from "node:test";

import type { InstalledBlueprint } from "../../../src/editor/blueprints/catalog.ts";
import { blueprintValueIssues } from "../../../src/editor/blueprints/values.ts";

const selectors: Record<string, Record<string, unknown>> = {
  delay: { number: { min: 0, max: 1000 } },
  mode: { select: { options: ["on", { label: "Sleeping", value: "night" }] } },
  modes: { select: { options: ["on", "off"], multiple: true } },
  custom: { select: { options: ["on"], custom_value: true } },
  enabled: { boolean: null },
  sensor: { entity: { domain: "sensor" } },
  lights: { entity: { multiple: true } },
  name: { text: {} },
  room: { area: {} },
  tags: { label: { multiple: true } },
  levels: { floor: { multiple: true } },
  controller: { device: {} },
};
const installed: InstalledBlueprint[] = [
  {
    path: "test/demo.yaml",
    name: "Test",
    inputs: Object.entries(selectors).map(([id, selector]) => ({
      id,
      name: id,
      required: true,
      selector,
    })),
  },
];

function instance(...lines: string[]) {
  return (
    "use_blueprint:\n  path: test/demo.yaml\n  input:\n" +
    lines.map((line) => "    " + line + "\n").join("")
  );
}

test("place messages on exact literals without quoting user data", () => {
  const text = instance(
    "delay: '1001' # outside",
    "mode: private_value",
    "enabled: strange",
    "sensor: wrong",
    "lights: [light.good, 'invalid id']",
    "modes: [on, bad]",
  ).replaceAll("\n", "\r\n");
  const issues = blueprintValueIssues(text, installed);
  assert.deepEqual(
    issues.map(({ start, end, code }) => [text.slice(start, end), code]),
    [
      ["'1001'", "blueprint.input.number"],
      ["private_value", "blueprint.input.select"],
      ["strange", "blueprint.input.boolean"],
      ["wrong", "blueprint.input.entity"],
      ["'invalid id'", "blueprint.input.entity"],
      ["bad", "blueprint.input.select"],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(issues),
    /1001|private_value|strange|wrong|invalid id|bad/,
  );
});

test("respect coercion, custom options, registry IDs and known labels", () => {
  for (const [delay, enabled] of [
    ["0", "no"],
    ["'1e3'", "'off'"],
    ["'1_000'", "1"],
    ["1000", "true"],
    ["0.5", "'enable'"],
  ]) {
    const text = instance(
      "delay: " + delay,
      "enabled: " + enabled,
      "mode: night",
      "custom: arbitrary",
      "sensor: SENSOR.ROOM",
      "lights: [light.lamp, 'a1234567890123456789012345678901']",
      "modes: [on, off]",
    );
    assert.deepEqual(blueprintValueIssues(text, installed), []);
  }
});

test("distinguish list selectors from single values and check numeric bounds", () => {
  for (const line of [
    "modes: on",
    "lights: light.hall",
    "sensor: [sensor.a]",
    "delay: -2",
    "delay: nope",
    "mode: Sleeping",
    "mode: [on]",
  ]) {
    assert.equal(
      blueprintValueIssues(instance(line), installed).length,
      1,
      line,
    );
  }
});

test("skip templates, references, malformed YAML and absent or ambiguous definitions", () => {
  for (const line of [
    "delay: '{{ wait }}'",
    "enabled: '{% if something %}yes{% endif %}'",
    "sensor: !secret entity",
    "delay: &anchor text",
    "lights: [*values]",
    "sensor: {{ entity }}",
    "delay: [",
    "unknown: value",
    "name: 0",
    "delay: 0\n    delay: 2000",
  ])
    assert.deepEqual(blueprintValueIssues(instance(line), installed), [], line);
  assert.deepEqual(blueprintValueIssues(instance("delay: 9999"), []), []);
  assert.deepEqual(
    blueprintValueIssues(instance("delay: 9999"), [...installed, ...installed]),
    [],
  );
  assert.deepEqual(
    blueprintValueIssues(
      "variables:\n  " + instance("delay: 9999").replaceAll("\n", "\n  "),
      installed,
    ),
    [],
  );
});

test("blank required keys receive the warning, including before a sibling or comment", () => {
  const text =
    "use_blueprint:\n  path: motion.yaml\n  input:\n    motion: # choose one\n    lamp: \n    other:\n      entity_id: light.hall\n";
  const found = blueprintValueIssues(text, [
    {
      name: "Motion",
      path: "motion.yaml",
      inputs: ["motion", "lamp", "other"].map((id) => ({
        id,
        name: id,
        required: true,
      })),
    },
  ]);
  assert.deepEqual(
    found.map((issue) => text.slice(issue.start, issue.end)),
    ["motion", "lamp"],
  );
});

test("registry selectors check list shape and string IDs without guessing membership", () => {
  const text = instance(
    "room: [kitchen]",
    "tags: upstairs",
    "levels: [loft, 123]",
    "controller: 42",
  );
  assert.deepEqual(
    blueprintValueIssues(text, installed).map(({ start, end, code }) => [
      text.slice(start, end),
      code,
    ]),
    [
      ["[kitchen]", "blueprint.input.area"],
      ["upstairs", "blueprint.input.label"],
      ["123", "blueprint.input.floor"],
      ["42", "blueprint.input.device"],
    ],
  );
  assert.deepEqual(
    blueprintValueIssues(
      instance(
        "room: kitchen",
        "tags: [upstairs]",
        "levels: ['123']",
        "controller: '{{ device }}'",
      ),
      installed,
    ),
    [],
  );
});
