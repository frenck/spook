import assert from "node:assert/strict";
import test from "node:test";

import { movedBlock } from "../../../src/editor/live/moved-lines.ts";

const text = `conditions:
  - condition: state
    entity_id: light.hall
  - condition: state
    entity_id: light.kitchen
actions:
  - action: light.turn_on
    data:
      brightness: "{{ level }}"`;
const hall = { line: 1, endLine: 2 };
const kitchen = { line: 3, endLine: 4 };
const from = text.indexOf('"{{');
const template = {
  line: 8,
  endLine: 8,
  templateRange: [from, text.length] as [number, number],
};

type Edit = [offset: number, length: number, text: string];

function move(block: Parameters<typeof movedBlock>[1], ...edits: Edit[]) {
  const at = (offset: number) => {
    const lines = text.slice(0, offset).split("\n");
    return { line: lines.length - 1, character: lines.at(-1)!.length };
  };
  const changes = edits.map(([offset, length, value]) => ({
    range: { start: at(offset), end: at(offset + length) },
    rangeOffset: offset,
    rangeLength: length,
    text: value,
  }));
  const after = [...edits]
    .sort(([a], [b]) => b - a)
    .reduce(
      (result, [offset, length, value]) =>
        result.slice(0, offset) + value + result.slice(offset + length),
      text,
    );
  const lines = after.split("\n");
  const doc = {
    lineCount: lines.length,
    lineAt: (line: number) => ({ text: lines[line] }),
  };
  return movedBlock(
    ...([doc, block, changes] as unknown as Parameters<typeof movedBlock>),
  );
}

const start = (line: number) =>
  text.split("\n").slice(0, line).join("\n").length + (line ? 1 : 0);
const end = (line: number) => start(line + 1) - 1;

test("an edit in one block leaves the ones around it alone", () => {
  const at = text.indexOf("light.kitchen");
  assert.equal(move(kitchen, [at, 5, "fan"]), undefined);
  assert.deepEqual(move(hall, [at, 5, "fan"]), hall);
  assert.deepEqual(move(template, [at, 5, "fan"]), {
    ...template,
    templateRange: [from - 2, text.length - 2],
  });
});

test("whole lines above a block move it", () => {
  assert.deepEqual(move(kitchen, [0, 0, "alias: Hall\n"]), {
    line: 4,
    endLine: 5,
  });
  assert.deepEqual(move(kitchen, [start(1), start(3) - start(1), ""]), {
    line: 1,
    endLine: 2,
  });
  assert.equal(move(kitchen, [end(2), start(3) + 2 - end(2), ""]), undefined);
});

test("Enter only makes room, and a line typed there belongs to the block when it is deeper", () => {
  assert.deepEqual(move(hall, [end(2), 0, "\n    "]), hall);
  assert.deepEqual(move(kitchen, [end(2), 0, "\n    "]), {
    line: 4,
    endLine: 5,
  });
  assert.equal(move(hall, [end(2), 0, "\n    state: on"]), undefined);
  assert.equal(move(hall, [end(2) - 3, 0, "\n"]), undefined);
});

test("a template keeps its value until somebody edits that value", () => {
  assert.equal(move(template, [from + 4, 5, "bright"]), undefined);
  assert.deepEqual(move(template, [end(7), 0, "\n      # Dim"]), {
    line: 9,
    endLine: 9,
    templateRange: [from + 12, text.length + 12],
  });
  assert.deepEqual(move(template, [text.length, 0, "\n"]), template);
});

test("edits on several places at once each count", () => {
  const at = text.indexOf("light.kitchen");
  assert.deepEqual(move(kitchen, [0, 0, "a: 1\n"], [end(4), 0, "\n"]), {
    line: 4,
    endLine: 5,
  });
  assert.equal(move(kitchen, [0, 0, "a: 1\n"], [at, 0, "x"]), undefined);
});
