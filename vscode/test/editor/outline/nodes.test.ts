import assert from "node:assert/strict";
import test from "node:test";

import { outline } from "../../../src/editor/navigation/outline.ts";
import type { OutlineItem } from "../../../src/editor/navigation/outline-item.ts";
import { indexNodes, outlineNodes } from "../../../src/editor/outline/nodes.ts";

function item(
  name: string,
  kind: OutlineItem["kind"],
  start: number,
  children: OutlineItem[] = [],
  detail?: string,
): OutlineItem {
  return {
    kind,
    name,
    detail,
    children,
    start,
    end: start + 20,
    selectionStart: start + 2,
    selectionEnd: start + 6,
  };
}

test("structure keeps its nesting and selects the same range as the symbol", () => {
  const nodes = outlineNodes({
    structure: [
      item("Actions", "group", 10, [
        item("Turn on", "step", 14, [], "light.hall"),
      ]),
    ],
    uses: [],
  });

  assert.equal(nodes.length, 1);
  const [actions] = nodes;
  assert.equal(actions.id, "structure/0");
  assert.equal(actions.icon, "symbol-namespace");
  assert.deepEqual(actions.target, { start: 12, end: 16 });

  const [step] = actions.children;
  assert.equal(step.id, "structure/0/0");
  assert.equal(step.label, "Turn on");
  assert.equal(step.description, "light.hall");
  assert.equal(step.icon, "symbol-function");
});

test("entities list once, in document order, counting every use", () => {
  const [entities] = outlineNodes({
    structure: [],
    uses: [
      { id: "light.hall", start: 90 },
      { id: "binary_sensor.door", start: 40 },
      { id: "light.hall", start: 120 },
    ],
  });

  assert.equal(entities.label, "Entities");
  assert.equal(entities.description, "2");
  assert.deepEqual(
    entities.children.map(({ label, entity, target }) => [
      label,
      entity?.uses,
      target,
    ]),
    [
      ["binary_sensor.door", 1, { start: 40, end: 58 }],
      ["light.hall", 2, { start: 90, end: 100 }],
    ],
  );
});

test("scripts, automations and the blueprint count as dependencies", () => {
  const nodes = outlineNodes({
    structure: [],
    uses: [
      { id: "script.welcome", start: 50 },
      { id: "light.hall", start: 70 },
      { id: "automation.night", start: 90 },
    ],
    blueprint: { path: "frenck/arrival.yaml", start: 10, end: 29, inputs: [] },
  });

  assert.deepEqual(
    nodes.map(({ id }) => id),
    ["entities", "dependencies"],
  );
  assert.deepEqual(
    nodes[0].children.map(({ label }) => label),
    ["light.hall"],
  );
  assert.deepEqual(
    nodes[1].children.map(({ label, description }) => [label, description]),
    [
      ["frenck/arrival.yaml", "Blueprint"],
      ["script.welcome", undefined],
      ["automation.night", undefined],
    ],
  );
});

test("unreadable YAML says so instead of listing nothing", () => {
  const [entities] = outlineNodes({ structure: [], uses: undefined });

  assert.equal(entities.id, "entities");
  assert.equal(entities.children.length, 1);
  assert.equal(entities.children[0].icon, "warning");
  assert.equal(entities.children[0].target, undefined);
});

test("a document without references shows no empty groups", () => {
  assert.deepEqual(outlineNodes({ structure: [], uses: [] }), []);
});

test("every row has a unique id and clicks resolve through the index", () => {
  const nodes = outlineNodes({
    structure: [item("Triggers", "group", 0, [item("State", "trigger", 4)])],
    uses: [
      { id: "light.hall", start: 30 },
      { id: "light.hall", start: 60 },
      { id: "script.welcome", start: 80 },
    ],
    blueprint: {
      path: "a.yaml",
      start: 5,
      end: 11,
      inputs: [{ name: "door", start: 14, end: 18 }],
    },
  });
  const { places, entities } = indexNodes(nodes);

  assert.deepEqual(entities, ["light.hall", "script.welcome"]);
  assert.deepEqual(places.get("entity/light.hall"), { start: 30, end: 40 });
  assert.deepEqual(places.get("blueprint"), { start: 5, end: 11 });
  assert.deepEqual(places.get("input/door"), { start: 14, end: 18 });
  assert.deepEqual(places.get("entity/light.hall/1"), { start: 60, end: 70 });
  assert.deepEqual(places.get("structure/0/0"), { start: 6, end: 10 });
  // Groups are not clickable.
  assert.equal(places.has("entities"), false);

  const ids: string[] = [];
  const collect = (rows: typeof nodes) =>
    rows.forEach((row) => {
      ids.push(row.id);
      collect(row.children);
    });
  collect(nodes);
  assert.equal(new Set(ids).size, ids.length);
});

test("a repeated entity lists every use, each with its own place", () => {
  const [, , entities] = outlineNodes(
    {
      structure: [
        item("Triggers", "group", 0, [item("state", "trigger", 4)]),
        item("Actions", "group", 50, [item("Turn on", "step", 54)]),
      ],
      uses: [
        { id: "light.hall", start: 60 },
        { id: "light.hall", start: 10 },
        { id: "binary_sensor.door", start: 12 },
      ],
    },
    (offset) => Math.floor(offset / 10) + 1,
  );

  const [hall, door] = entities.children;
  assert.deepEqual(hall.entity, { id: "light.hall", uses: 2 });
  assert.deepEqual(hall.target, { start: 10, end: 20 });
  assert.deepEqual(
    hall.children.map(({ id, label, description, target }) => [
      id,
      label,
      description,
      target,
    ]),
    [
      [
        "entity/light.hall/0",
        "Line 2",
        "Triggers › state",
        { start: 10, end: 20 },
      ],
      [
        "entity/light.hall/1",
        "Line 7",
        "Actions › Turn on",
        { start: 60, end: 70 },
      ],
    ],
  );
  // A single use is the row itself.
  assert.deepEqual(door.children, []);
});

test("without line numbers, uses are counted instead", () => {
  const [entities] = outlineNodes({
    structure: [],
    uses: [
      { id: "light.hall", start: 5 },
      { id: "light.hall", start: 25 },
    ],
  });

  assert.deepEqual(
    entities.children[0].children.map(({ label, description }) => [
      label,
      description,
    ]),
    [
      ["Occurrence 1", undefined],
      ["Occurrence 2", undefined],
    ],
  );
});

test("a dashboard entity is placed by its card, not by itself", () => {
  const [, entities] = outlineNodes(
    {
      structure: [
        item("Home", "view", 0, [
          item("entities", "card", 2, [item("light.hall", "entity", 4)]),
        ]),
      ],
      uses: [
        { id: "light.hall", start: 6 },
        { id: "light.hall", start: 8 },
      ],
    },
    () => 1,
  );

  assert.equal(entities.children[0].children[0].description, "Home › entities");
});

test("blueprint inputs come before entities and select their keys", () => {
  const nodes = outlineNodes({
    structure: [],
    uses: [{ id: "binary_sensor.door", start: 70 }],
    blueprint: {
      path: "frenck/arrival.yaml",
      start: 10,
      end: 29,
      inputs: [
        { name: "door", value: "binary_sensor.door", start: 64, end: 68 },
        { name: "lights", value: "2 items", start: 90, end: 96 },
      ],
    },
  });

  assert.deepEqual(
    nodes.map(({ id }) => id),
    ["inputs", "entities", "dependencies"],
  );
  const [inputs] = nodes;
  assert.equal(inputs.description, "2");
  assert.deepEqual(
    inputs.children.map(({ id, label, description, icon, target }) => [
      id,
      label,
      description,
      icon,
      target,
    ]),
    [
      [
        "input/door",
        "door",
        "binary_sensor.door",
        "symbol-parameter",
        { start: 64, end: 68 },
      ],
      [
        "input/lights",
        "lights",
        "2 items",
        "symbol-parameter",
        { start: 90, end: 96 },
      ],
    ],
  );
});

test("an instance without inputs shows no empty group", () => {
  const nodes = outlineNodes({
    structure: [],
    uses: [],
    blueprint: { path: "a.yaml", start: 0, end: 6, inputs: [] },
  });

  assert.deepEqual(
    nodes.map(({ id }) => id),
    ["dependencies"],
  );
});

test("identical nested actions have distinct descriptions and exact targets even on one line", () => {
  const step = "{alias: Pulse, action: light.toggle}";
  const text = `actions:
  - parallel:
      - choose:
          - alias: Welcome
            conditions: []
            sequence: [${step}, {delay: 1}, ${step}]
      - repeat:
          count: 2
          sequence: [${step}]
`;
  const nodes = outlineNodes({
    structure: outline(text, "automation"),
    uses: [],
  });
  const [choose, repeat] = nodes[0].children[0].children;
  const branch = choose.children[0];
  assert.equal(branch.label, "Welcome");
  const [first, delay, second] = branch.children[1].children;
  assert.equal(first.label, "Pulse");
  assert.equal(first.description, "light.toggle · 1 of 2");
  assert.equal(second.description, "light.toggle · 2 of 2");
  assert.equal(delay.description, undefined);
  const third = repeat.children[0].children[0];
  assert.equal(third.description, "light.toggle");
  const { places } = indexNodes(nodes);
  assert.deepEqual(
    [first, second, third].map((node) => places.get(node.id)),
    Array.from(text.matchAll(/Pulse/g), (match) => ({
      start: match.index,
      end: match.index + 5,
    })),
  );
});
