import assert from "node:assert/strict";
import test from "node:test";
import { selectorPosition } from "../../../../src/editor/configuration/blueprints/selector-position.ts";

const header = `# 👻
blueprint:
  domain: automation
  input:
    lamp:
      selector:
        `;

function lookup(raw: string) {
  return selectorPosition(raw.replace("¦", ""), raw.indexOf("¦"));
}

test("blank and partially typed selector names retain raw replacement coordinates", () => {
  for (const key of ["¦", "ent¦", "en¦tity: {}"]) {
    const text = header.replaceAll("\n", "\r\n");
    const word = key.replace("¦", "").split(":")[0];
    assert.deepEqual(lookup(text + key + " # keep"), {
      start: text.length,
      end: text.length + word.length,
      word,
      existing: [],
    });
  }
});

test("nested section options exclude the current key and retain siblings", () => {
  const text = `blueprint:
  domain: script
  input:
    options:
      input:
        lamp:
          selector:
            entity:
              filter: {domain: light}
              `;
  for (const [key, word] of [
    ["¦", ""],
    ["mu¦", "mu"],
    ["mu¦ltiple: true", "multiple"],
  ]) {
    assert.deepEqual(lookup(text + key + "\n              reorder: true"), {
      start: text.length,
      end: text.length + word.length,
      word,
      selector: "entity",
      existing: ["filter", "reorder"],
    });
  }
});

test("existing flow keys resolve only at the type and direct option levels", () => {
  const text = header.trimEnd() + " {number: {min: 0, max: 10}}";
  assert.equal(lookup(text.replace("number", "num¦ber"))?.word, "number");
  const option = lookup(text.replace("min", "m¦in"));
  assert.equal(option?.selector, "number");
  assert.deepEqual(option?.existing, ["max"]);
});

test("skip unrelated mappings, deeper filters and ambiguous YAML", () => {
  for (const raw of [
    header + "entity:\n          filter:\n            dom¦",
    header + "entity:\n          multiple: tr¦ue",
    header + "entity:\n          # mu¦",
    header + "entity:\n          <<: *base\n          mu¦",
    header + "entity: &shared\n          mu¦",
    header + "entity: !custom\n          mu¦",
    header + "entity:\n          mu¦\n        number: {}",
    header + "entity:\n          - mu¦",
    header + "entity:\n          mu¦\n          broken: [",
    header.replace("selector:", "default:\n        selector:") + "  en¦",
    header.replace("blueprint:", "other:") + "en¦",
    "actions:\n  - selector:\n      en¦",
    "description: |\n  " + header.replaceAll("\n", "\n  ") + "en¦",
  ])
    assert.equal(lookup(raw), undefined, raw);
});
