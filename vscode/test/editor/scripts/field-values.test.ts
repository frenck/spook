import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { scriptFieldValues } from "../../../src/editor/scripts/field-values.ts";

function suggest(marked: string) {
  return scriptFieldValues(marked.replace("¦", ""), marked.indexOf("¦"));
}

const script = "alias: 🌙\r\nfields:\r\n  room:\r\n    ";
const flags = [
  { label: "true", insert: "true" },
  { label: "false", insert: "false" },
];

test("script field flags replace only the typed value and keep comments", () => {
  for (const key of ["required", "advanced"]) {
    const prefix = script + key + ": ";
    for (const [prefixValue, closing] of [
      ["", ""],
      ["tr", ""],
      ["'f", "'"],
    ]) {
      const result = suggest(
        prefix + prefixValue + "¦" + closing + " # note\r\nsequence: []",
      );
      assert.deepEqual(result, {
        start: prefix.length,
        end: prefix.length + prefixValue.length + closing.length,
        items: flags,
      });
    }
  }
});

test("default and example use only their own field's selector, including later declarations", () => {
  for (const key of ["default", "example"]) {
    const prefix = script + key + ": ";
    assert.deepEqual(
      suggest(prefix + "¦\n    selector:\n      boolean:\nsequence: []")?.items,
      flags,
    );
    const text =
      prefix +
      "¦ # keep\n    selector:\n      select:\n        options: [blue, 'on', 'false', '10', 'Bright: red', '2020-01-01']\nsequence: []";
    const result = suggest(text)!;
    assert.deepEqual(
      result.items.map((item) => item.label),
      ["blue", "on", "false", "10", "Bright: red", "2020-01-01"],
    );
    for (const { label, insert } of result.items) {
      const yaml = text.replace("¦", insert);
      assert.equal(parse(yaml).fields.room[key], label);
    }
    assert.equal(
      suggest(prefix + "¦\n  other:\n    selector: {boolean: {}}"),
      undefined,
    );
  }
});

test("select option labels do not replace values, and single quotes stay valid", () => {
  const text =
    script +
    "selector: {select: {options: [{label: Room, value: \"Sam's room\"}]}}\n    default: 'S¦'";
  assert.deepEqual(suggest(text)?.items, [
    { label: "Sam's room", insert: "'Sam''s room'" },
  ]);
});

test("skip suffixes, multiline values, dynamic fields and unrelated positions", () => {
  for (const text of [
    script + "advanced: tr¦ue",
    script + "required: ¦# note",
    script + "required: t¦ more",
    script + "required: ¦\n      continued",
    script + "description: |\n      advanced: ¦",
    script + "required: !secret ¦",
    script + "required: ¦\n    required: true",
    script + "<<: *other\n    advanced: ¦",
    script + "selector: {boolean: &flag {}}\n    default: ¦",
    script + "selector: {select: {options: [!secret key]}}\n    default: ¦",
    script + 'selector: {select: {options: ["{{ name }}"]}}\n    default: ¦',
    script +
      "selector: {select: {multiple: true, options: [red]}}\n    default: ¦",
    script + "selector:\n      select:\n        required: ¦",
    script + "selector: {text: {}}\n    example: ¦",
    script + "default: ¦",
    "fields: &fields\n  room:\n    advanced: ¦",
    "fields:\n  name: !custom\n    advanced: ¦",
    "data:\n  fields:\n    room:\n      required: ¦",
    "sequence:\n  - action: test.run\n    data:\n      required: ¦",
  ])
    assert.equal(suggest(text), undefined, text);
});
