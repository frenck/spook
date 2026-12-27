import assert from "node:assert/strict";
import test from "node:test";

import { inputCard } from "../../../src/editor/hover/input-cards.ts";

test("field and value hovers distinguish typed form defaults from the selected value", () => {
  for (const initial of [0, false, "off"]) {
    const meta = { default: initial };
    for (const value of [undefined, "on"]) {
      const card = inputCard("action", "value", meta, undefined, value);
      assert.deepEqual(card.facts, [
        { label: "Form default", value: JSON.stringify(initial) },
      ]);
      assert.equal(card.value, value);
    }
  }
});

test("omit private, dynamic and incompatible form defaults", () => {
  for (const meta of [
    { example: 42 },
    { default: "secret", sensitive: true },
    { default: "private", selector: { text: { type: "password" } } },
    { default: "{{ template }}" },
    { default: "https://example.org" },
    { default: 101, selector: { number: { max: 100 } } },
    { default: 5 },
  ]) {
    const card = inputCard("action", "value", meta, {
      required: false,
      minimum: 10,
    });
    assert.ok(!card.facts?.some((f) => f.label === "Form default"));
  }
  assert.deepEqual(inputCard("action", "pin", { default: 1234 }).facts, []);
});
