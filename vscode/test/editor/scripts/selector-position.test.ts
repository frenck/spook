import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument, visit } from "yaml";

import { selectorProbe } from "../../../src/editor/scripts/selector-position.ts";

function spot(marked: string, key = "Room") {
  const probe = selectorProbe(marked.replace("¦", ""), marked.indexOf("¦"));
  if (!probe) return;
  const doc = parseDocument(probe.text, {
    stringKeys: true,
    logLevel: "error",
  });
  if (doc.errors.length) return;
  let result: ReturnType<typeof probe.position>;
  visit(doc, {
    Pair(_, pair) {
      if (String(pair.key) === key)
        result = probe.position(pair.key, pair.value, "Room");
    },
  });
  return result;
}

const call = "sequence:\n  - action: script.porch\n    data:\n      ";
const fields = "fields:\r\n  Room:\r\n    ";

test("plain input ranges retain the original indentation for list and target expansion", () => {
  for (const word of ["", "fa"]) {
    const prefix = call + "'Room':   ";
    assert.deepEqual(spot(prefix + word + "¦"), {
      kind: "value",
      path: "",
      input: "Room",
      quote: "",
      list: false,
      existing: [],
      start: prefix.length,
      end: prefix.length + word.length,
      block: { start: prefix.length - 3, indent: 6 },
    });
  }
});

test("quoted field defaults and examples include both quotes and leave comments in place", () => {
  for (const name of ["default", "example"]) {
    const prefix = fields + name + ": ";
    for (const word of ["'ha¦'", '"grü¦"', "¦"]) {
      assert.deepEqual(spot(prefix + word + " # note\r\nsequence: []", name), {
        kind: "value",
        path: "",
        input: "Room",
        quote: word[0] === "¦" ? "" : word[0],
        list: false,
        existing: [],
        start: prefix.length,
        end: prefix.length + word.length - 1,
      });
    }
  }
});

test("blank and partial target keys exclude siblings above and below", () => {
  const prefix = call + "Room:\n        entity_id: light.hall\n        ";
  for (const word of ["", "are"]) {
    assert.deepEqual(
      spot(prefix + word + "¦ # here\n        label_id: porch"),
      {
        kind: "field",
        path: "",
        input: "Room",
        start: prefix.length,
        end: prefix.length + word.length,
        used: new Set(["entity_id", "label_id"]),
      },
    );
  }
});

test("identify target values and existing items of only the relevant list", () => {
  const prefix = call + "Room:\n        'area_id': ";
  assert.deepEqual(spot(prefix + "kit¦"), {
    kind: "value",
    path: "",
    input: "Room",
    field: "area_id",
    quote: "",
    list: false,
    existing: [],
    start: prefix.length,
    end: prefix.length + 3,
    block: { start: prefix.length - 1, indent: 8 },
  });
  for (const target of [false, true]) {
    const list =
      call +
      "Room:" +
      (target ? "\n        label_id: porch\n        area_id:" : "") +
      "\n          - kitchen\n          - ";
    const value = spot(list + "'ki¦' # new\n          - 'hall'");
    assert.ok(value?.kind === "value" && value.list);
    assert.deepEqual(value.existing, ["kitchen", "hall"]);
    assert.equal(value.field, target ? "area_id" : undefined);
    assert.equal(value.start, list.length);
    assert.equal(value.end, list.length + 4);
    assert.equal(value.block, undefined);
  }
});

test("ignore unrelated markers, aliases, dynamic keys and ambiguous YAML", () => {
  for (const body of [
    "Room: true\n      Other: ¦",
    "Room: __spook_script_value__\n      Other: ¦",
    "Room: 'ki¦",
    "Room: ¦# note",
    "Room: ki¦tchen",
    "Room: &ref ¦",
    "Room: !secret ¦",
    "Room: [ki¦]",
    "Room: |\n        word: ¦",
    "Room: ¦\n        continued",
    "Room:\n        unrelated: ¦",
    "Room:\n        entity_id:\n          nested: ¦",
    "Room:\n        <<: *other\n        ¦",
    "Room: &ref\n        entity_id: ¦",
    "Room:\n        - !secret x\n        - ¦",
    "Room:\n        - '{{ name }}'\n        - ¦",
    "Room:\n        - *name\n        - ¦",
    "Room: ¦\n      Room: true",
  ])
    assert.equal(spot(call + body), undefined, body);
});
