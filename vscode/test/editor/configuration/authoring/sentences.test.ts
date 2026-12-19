import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "yaml";
import { sentences } from "../../../../src/editor/configuration/authoring/sentences.ts";

function analyze(text: string) {
  return sentences({
    domain: "custom_sentences",
    text,
    node: parseDocument(text).contents,
  });
}

test("sentence outlines and hover ranges include local vocabulary and skip arbitrary slot data", () => {
  const text = `# 👻
intents:
  SetLevel:
    data:
      - sentences: ["<set> {level}"]
        lists:
          level:
            range: {from: 1, to: 5}
        slots:
          lists: {fake: true}
expansion_rules:
  set: (set|change)
`.replaceAll("\n", "\r\n");
  const { symbols, fields, issues } = analyze(text);
  assert.deepEqual(issues, []);
  assert.deepEqual(
    symbols.map(({ start, end }) => text.slice(start, end)).sort(),
    ["SetLevel", "level", "set"],
  );
  const field = fields.find(({ label }) => label === "sentences")!;
  assert.equal(text.slice(field.start, field.end), "sentences");
  assert.match(field.description, /spoken/);
});

test("completion respects the cursor's mapping, including unfinished keys", () => {
  function keys(text: string) {
    return analyze(text)
      .suggestions(text.length)
      .map(({ key }) => key);
  }
  assert.ok(keys("").includes("intents"));
  const group = "intents:\n  Lights:\n    data:\n      - ";
  assert.ok(keys(group + "sen").includes("sentences"));
  const next = group + "sentences: [Lights]\n        ";
  assert.ok(keys(next).includes("slots"));
  assert.ok(!keys(next).includes("sentences"));
  assert.deepEqual(keys(next + "metadata:\n          "), []);
  assert.ok(keys("lists:\n  level:\n    range:\n      ").includes("from"));
});

test("diagnostics point to invalid bounds, steps and sentence shapes", () => {
  const text = `lists:
  level:
    range: {from: 8, to: 2, step: 0}
  count:
    range: {from: many}
intents:
  Wrong:
    data:
      - sentences: scalar
      - sentences: [{slot}]
`;
  assert.deepEqual(
    analyze(text)
      .issues.map(({ start, end }) => text.slice(start, end))
      .sort(),
    ["0", "2", "many", "range", "sentences", "{slot}"],
  );
  assert.deepEqual(
    analyze("lists:\n  count:\n    range: {from: 1, to: 1}").issues,
    [],
  );
});

test("intent data entries need a sentence group", () => {
  const text =
    "intents:\n  Lights:\n    data:\n      - hello\n      - slots: {}";
  assert.deepEqual(
    analyze(text).issues.map(({ start, end }) => text.slice(start, end)),
    ["hello", "slots"],
  );
});
