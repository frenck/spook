import assert from "node:assert/strict";
import test from "node:test";
import { indexNodes, outlineNodes } from "../../../src/editor/outline/nodes.ts";
import type { OutlineItem } from "../../../src/editor/navigation/outline-item.ts";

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
    blueprint: { path: "frenck/arrival.yaml", start: 10, end: 29 },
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
    blueprint: { path: "a.yaml", start: 5, end: 11 },
  });
  const { places, entities } = indexNodes(nodes);

  assert.deepEqual(entities, ["light.hall", "script.welcome"]);
  assert.deepEqual(places.get("entity/light.hall"), { start: 30, end: 40 });
  assert.deepEqual(places.get("blueprint"), { start: 5, end: 11 });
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
