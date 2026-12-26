import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  reshapes,
  type Shape,
} from "../../../../src/editor/automations/reshape/plan.ts";
import { selectedSteps } from "../../../../src/editor/automations/wrap/steps.ts";

// ¦ marks the cursor, or both ends of the selection.
function read(marked: string) {
  const text = marked.replaceAll("¦", "");
  const from = marked.indexOf("¦");
  const to = marked.lastIndexOf("¦");
  const steps = selectedSteps(
    text,
    "automation",
    from,
    to === from ? to : to - 2,
  );
  assert.ok(steps, marked);
  return { text, found: reshapes(text, "automation", steps) };
}

function apply(shape: Shape, marked: string) {
  const { text, found } = read(marked);
  const [, plan] = found.find(([name]) => name === shape) ?? [];
  if (!plan) return;
  const { start, end, head, placeholder, tail } = plan;
  const cursor =
    tail === undefined ? "" : placeholder ? `<${placeholder}>` : "¦";
  return text.slice(0, start) + head + cursor + (tail ?? "") + text.slice(end);
}

const light = (id: string, extra = "") =>
  `  - action: light.turn_on\n    target:\n      entity_id: ${id}\n${extra}`;

test("steps that do the same become one, and split again", () => {
  const separate =
    "actions:\n" + light("light.a") + light("light.b") + light("light.c");
  const together = `actions:
  - action: light.turn_on
    target:
      entity_id:
        - light.a
        - light.b
        - light.c
`;
  assert.equal(
    apply("combine", separate.replace("light.b", "li¦ght.b")),
    together,
  );
  assert.equal(apply("split", together.replace("turn", "tu¦rn")), separate);
});

test("a selection combines only what is in it", () => {
  const first = "actions:\n¦" + light("light.a") + light("light.b");
  assert.deepEqual(parse(apply("combine", first + "¦" + light("light.c"))!), {
    actions: [
      {
        action: "light.turn_on",
        target: { entity_id: ["light.a", "light.b"] },
      },
      { action: "light.turn_on", target: { entity_id: "light.c" } },
    ],
  });
});

test("steps that differ, or say more, stay apart", () => {
  const data = "    data:\n      brightness_pct: ";
  for (const second of [
    light("light.a"),
    light("light.b", data + "5\n"),
    light("light.b", "    alias: Second\n"),
    "  # Not this one\n" + light("light.b"),
    light("light.b").replace("turn_on", "turn_off"),
  ])
    assert.equal(
      apply("combine", "actions:\n" + light("light.¦a") + second),
      undefined,
      second,
    );
  const template = light("light.a", data + '"{{ x }}"\n');
  assert.equal(
    apply("combine", "actions:\n¦" + template + template.replace(".a", ".b")),
    undefined,
  );
});

test("steps that Home Assistant reads differently stay apart", () => {
  const combined = (first: string, second: string) =>
    apply(
      "combine",
      "actions:\n¦" +
        light("light.a", `    data:\n      value: ${first}\n`) +
        light("light.b", `    data:\n      value: ${second}\n`),
    );
  assert.equal(combined("010", "10"), undefined);
  assert.equal(combined("on", '"on"'), undefined);
  assert.ok(combined("010", "010"));
  assert.ok(combined("red", '"red"'));
});

const chain = `actions:
  - alias: Greet
    i¦f:
      - condition: a
      - "{{ now() }}" # Always
    then:
      - delay: 1
    else:
      - if: "{{ b }}"
        then:
          - delay: 2

          - delay: 3
        else:
          - delay: 4
  - delay: 5
`;

test("if, else if and else become a choose", () => {
  assert.equal(
    apply("choose", chain),
    `actions:
  - alias: Greet
    choose:
      - conditions:
          - condition: a
          - "{{ now() }}" # Always
        sequence:
          - delay: 1
      - conditions: "{{ b }}"
        sequence:
          - delay: 2

          - delay: 3
    default:
      - delay: 4
  - delay: 5
`,
  );
});

test("a comment that would get lost keeps the block as it is", () => {
  const commented = chain.replace("then:\n", "then: # Hi\n");
  assert.equal(apply("choose", commented), undefined);
});

test("a choose with one option becomes an if, and back", () => {
  const choose = `actions:
  - choose:
      - conditions:
          - condition: a
        sequence:
          - delay: 1
    default: []
`;
  const result = apply("if", choose.replace("choose", "ch¦oose"));
  assert.equal(
    result,
    `actions:
  - if:
      - condition: a
    then:
      - delay: 1
    else: []
`,
  );
  assert.equal(apply("choose", result.replace("if:", "i¦f:")), choose);
});

test("more options, and what happens otherwise", () => {
  const block = "actions:\n  - i¦f: []\n    then:\n      - delay: 1\n";
  assert.equal(
    apply("otherwise", block),
    block.replace("¦", "").trimEnd() + "\n    else:\n      - ¦\n",
  );
  assert.equal(apply("otherwise", chain), undefined);

  const choose =
    "actions:\n  - ch¦oose:\n      - conditions: []\n        sequence: []\n";
  assert.equal(
    apply("option", choose),
    choose.replace("¦", "").trimEnd() +
      "\n      - conditions:\n          - ¦\n        sequence: []\n",
  );
});

const motion = `triggers:
  - trigger: state
    entity_id: binary_sensor.hall
    to: "on"
`;

test("what a motion sensor turned on goes off again when it is quiet", () => {
  const text = motion + "actions:\n" + light("light.a¦");
  assert.equal(
    apply("later", text),
    text.replace("¦", "") +
      `  - wait_for_trigger:
      - trigger: state
        entity_id: binary_sensor.hall
        to: "off"
        for: "<00:02:00>"
  - action: light.turn_off
    target:
      entity_id: light.a
`,
  );
});

test("without one sensor to wait for, it is a matter of time", () => {
  const two = motion + motion.split("\n").slice(1).join("\n");
  const later = apply("later", two + "actions:\n" + light("light.a¦"))!;
  assert.match(later, /- delay: "<00:05:00>"\n {2}- action: light.turn_off\n/);

  const waits = motion + "actions:\n" + light("light.a¦") + "  - delay: 5\n";
  assert.equal(apply("later", waits), undefined);
  const scene = light("scene.a¦").replace("light.turn", "scene.turn");
  assert.equal(apply("later", motion + "actions:\n" + scene), undefined);
});

test("a note stays with the block it is about", () => {
  const block = `actions:
  - note: Only at night
    if: "{{ a }}"
    then:
      - delay: 1
`;
  const result = apply("choose", block.replace("if:", "i¦f:"));
  assert.equal(parse(result!).actions[0].note, "Only at night");
});
