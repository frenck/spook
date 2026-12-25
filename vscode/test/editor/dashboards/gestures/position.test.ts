import assert from "node:assert/strict";
import test from "node:test";

import { gesturePosition } from "../../../../src/editor/dashboards/gestures/position.ts";

function inspect(source: string) {
  const offset = source.indexOf("|");
  const text = source.replace("|", "");
  const result = gesturePosition(text, offset);
  if (!result) return;
  const { start, end, ...context } = result;
  return { ...context, replaced: text.slice(start, end) };
}
const card =
  "views:\r\n  - title: 🌙\r\n    cards:\r\n      - type: button\r\n        ";
const gesture = card + "tap_action:\r\n          ";

test("recognize all six gestures, empty lines and unfinished sibling names", () => {
  for (const name of [
    "tap_action",
    "hold_action",
    "double_tap_action",
    "icon_tap_action",
    "icon_hold_action",
    "icon_double_tap_action",
  ]) {
    for (const word of ["", "nav"]) {
      assert.deepEqual(inspect(card + name + ":\n          " + word + "|"), {
        kind: "key",
        key: word,
        existing: [],
        quote: "",
        replaced: word,
      });
    }
  }
  assert.deepEqual(
    inspect(
      gesture +
        "action: navigate\r\n          | # later\r\n          confirmation: true",
    ),
    {
      kind: "key",
      key: "",
      action: "navigate",
      existing: ["action", "confirmation"],
      quote: "",
      replaced: "",
    },
  );
});

test("hover in a key, preserving punctuation, sibling keys and the selected action", () => {
  for (const quote of ["", "'", '"']) {
    assert.deepEqual(
      inspect(
        gesture +
          quote +
          "navi|gation_path" +
          quote +
          ": /wall/night # keep\n          action: navigate",
      ),
      {
        kind: "key",
        key: "navigation_path",
        action: "navigate",
        existing: ["action"],
        quote,
        replaced: "navigation_path",
      },
    );
  }
  assert.deepEqual(
    inspect(card + "tap_action: {ac|tion: toggle, confirmation: true}"),
    {
      kind: "key",
      key: "action",
      action: "toggle",
      existing: ["confirmation"],
      quote: "",
      replaced: "action",
    },
  );
});

test("action values include blank and half-typed quoted scalars and flow mappings", () => {
  for (const value of ["action: |", "action:|", "action: | # later"]) {
    assert.deepEqual(inspect(gesture + value), {
      kind: "value",
      key: "action",
      existing: ["action"],
      quote: "",
      replaced: "",
    });
  }
  for (const quote of ["", "'", '"']) {
    assert.deepEqual(
      inspect(
        gesture + "action: " + quote + "per|form-action" + quote + " # comment",
      ),
      {
        kind: "value",
        key: "action",
        action: "perform-action",
        existing: ["action"],
        quote,
        replaced: "perform-action",
      },
    );
  }
  assert.equal(inspect(gesture + "action: 'nav|")?.action, "nav");
  assert.equal(
    inspect(card + 'tap_action: {"action":"na|vigate", navigation_path: /wall}')
      ?.action,
    "navigate",
  );
  assert.equal(inspect(card + "tap_action: {action: toggle, |}")?.kind, "key");
});

test("limit positions to direct built-in gesture fields and action values", () => {
  for (const source of [
    gesture + "# action: to|ggle",
    gesture + "action: navigate # nav|",
    gesture + "navigation_path: |",
    gesture + "perform_action: |",
    gesture + "data:\n            action: |",
    gesture + "data: {action: |}",
    gesture + "action: !secret |",
    gesture + "action: '{{ | }}'",
    card + "action: |",
    card + "fake_action:\n          action: |",
    card + "options:\n          tap_action:\n            action: |",
    card + "content: >\n          tap_action:\n            action: |",
    gesture.replace("type: button", "type: custom:widget") + "action: |",
    gesture.replace("title: 🌙", "strategy: {}") + "action: |",
    "strategy: {}\n" + gesture + "action: |",
  ])
    assert.equal(inspect(source), undefined, source);
});

test("nested layout slots and badges accept gesture completions", () => {
  for (const slot of [
    "badges: [{hold_action: {action: |}}]",
    "header: {card: {hold_action: {action: |}}}",
    "sidebar: {sections: [{cards: [{hold_action: {action: |}}]}]}",
    "cards: [{entities: [{icon_hold_action: {action: |}}]}]",
  ]) {
    assert.equal(inspect("views: [{" + slot + "}]")?.kind, "value");
  }
});
