import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { sentences } from "../../../../src/editor/configuration/authoring/sentences.ts";
import { useDutch } from "../../../dutch.ts";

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

test("list alternatives stop after one type, while range and mapped values offer their own fields", () => {
  const keys = (text: string) =>
    analyze(text)
      .suggestions(text.length)
      .map((item) => item.key);
  const list = "lists:\n  speed:\n    ";
  assert.deepEqual(keys(list), ["values", "range", "wildcard"]);
  for (const body of [
    "values: [slow]",
    "range: {from: 1, to: 5}",
    "wildcard: true",
  ]) {
    assert.deepEqual(keys(list + body + "\n    "), []);
  }
  assert.deepEqual(keys(list + "values:\n      - in: (fast|quick)\n        "), [
    "out",
    "context",
    "metadata",
  ]);
  const range = keys(list + "range:\n      from: 0\n      ");
  assert.ok(range.includes("words_language") && range.includes("fractions"));
  assert.ok(!range.includes("from"));
});

test("global rules and local list declarations show reference syntax without exposing values", () => {
  const text = `expansion_rules:
  change: (change|set)
intents:
  SetSpeed:
    data:
      - sentences: ["<change> {speed:level}"]
        lists:
          speed:
            range: {from: 1, to: 5, fractions: halves}
          mode:
            values:
              - in: fast
                out: private_value
`.replaceAll("\n", "\r\n");
  const { fields } = analyze(text);
  function help(label: string) {
    const field = fields.find((entry) => entry.label === label)!;
    assert.equal(text.slice(field.start, field.end), label);
    assert.doesNotMatch(field.description, /private_value/);
    return field.description;
  }
  assert.match(help("change"), /<change>/);
  assert.match(help("speed"), /\{speed:slot\}/);
  assert.match(help("fractions"), /halves.*tenths/);
  assert.match(help("out"), /intent/);
});

test("domain hints are offered only for intent data groups", () => {
  const group =
    "intents:\n  TurnOn:\n    data:\n      - sentences: [Lights]\n        ";
  const options = analyze(group).suggestions(group.length);
  for (const key of ["inferred_domain", "name_domains"]) {
    assert.ok(options.some((item) => item.key === key));
    assert.ok(
      !analyze("")
        .suggestions(0)
        .some((item) => item.key === key),
    );
  }
  const { fields } = analyze(
    group + "name_domains: [light]\n        inferred_domain: light",
  );
  assert.match(
    fields.find((field) => field.label === "name_domains")!.description,
    /\{name\}/,
  );
  assert.match(
    fields.find((field) => field.label === "inferred_domain")!.description,
    /without a name/,
  );
});

test("Dutch sentence hints keep expansion and slot syntax literal", (context) => {
  useDutch(context);
  const { fields } = analyze(
    "expansion_rules:\n  change: set\nlists:\n  speed:\n    values: [fast]\n",
  );
  assert.match(
    fields.find((row) => row.label === "change")!.description,
    /Gebruik <change>/,
  );
  assert.match(
    fields.find((row) => row.label === "speed")!.description,
    /Gebruik \{speed\}.*\{speed:slot\}/,
  );
});
