import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  scriptFieldSelector,
  scriptFieldValues,
} from "../../../src/editor/scripts/field-values.ts";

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

function selector(marked: string) {
  return scriptFieldSelector(marked.replace("¦", ""), marked.indexOf("¦"));
}

test("default and example resolve the selector and metadata of their own script field", () => {
  for (const key of ["default", "example"]) {
    const marked =
      script +
      "name: Room\r\n    required: true\r\n    " +
      key +
      ": li¦ # keep\r\n    selector: {entity: {filter: {domain: light}}}\r\n  other:\r\n    selector: {area: {}}";
    const result = selector(marked);
    assert.deepEqual(result?.input, {
      id: "room",
      name: "Room",
      required: true,
      selector: { entity: { filter: { domain: "light" } } },
    });
    assert.equal(result?.position.kind, "value");
    assert.equal(result.position.input, "room");
    assert.equal(
      marked.slice(result.position.start, result.position.end),
      "li",
    );
  }
});

test("script field positions retain list peers and nested target kinds", () => {
  const multiple = selector(
    script +
      "selector: {label: {multiple: true}}\n    example:\n      - quiet\n      - ni¦",
  );
  assert.equal(multiple?.position.kind, "value");
  assert.equal(multiple.position.list, true);
  assert.deepEqual(multiple.position.existing, ["quiet"]);
  assert.deepEqual(multiple.input, {
    id: "room",
    name: "room",
    required: false,
    selector: { label: { multiple: true } },
  });

  const target = selector(
    script + "selector: {target: {}}\n    default:\n      area_id: ha¦",
  );
  assert.equal(target?.position.kind, "value");
  assert.equal(target.position.field, "area_id");
  assert.deepEqual(target.input.selector, { target: {} });
});

test("script selector positions ignore invalid fields and unrelated or ambiguous YAML", () => {
  for (const marked of [
    script + "default: ¦\n  other:\n    selector: {device: {}}",
    script + "selector: {area: {}}\n    description: ¦",
    script + "selector: {device: {}}\n    required: ¦",
    script + "selector: {entity: {multiple: bad}}\n    example: ¦",
    script + "selector: {entity: {}, area: {}}\n    default: ¦",
    script + "selector: {device: &filter {}}\n    default: ¦",
    script + "selector: {label: {}}\n    example: !secret ¦",
    script + "selector: {entity: {}}\n    default: ¦\n    default: light.hall",
    script + "selector: {device: {}}\n    description: |\n      default: ¦",
    script + "selector: {device: {}}\n    default: ¦\nblueprint: {}",
    script + "selector: {device: {}}\n    default: ¦\nuse_blueprint: {}",
  ])
    assert.equal(selector(marked), undefined, marked);
});
