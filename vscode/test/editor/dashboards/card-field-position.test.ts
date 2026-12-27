import assert from "node:assert/strict";
import test from "node:test";

import { cardFieldPosition } from "../../../src/editor/dashboards/card-field-position.ts";

function slot(text: string) {
  return cardFieldPosition(text.replace("¦", ""), text.indexOf("¦"));
}

const cards = "views:\r\n  - title: 👻\r\n    cards:\r\n      - ";

test("recognize first and partial card keys and retain existing siblings", () => {
  for (const key of ["¦", "ty¦", "t¦y"]) {
    const word = key.replace("¦", "");
    assert.deepEqual(slot(cards + key + " # keep"), {
      start: cards.length,
      end: cards.length + word.length,
      word,
      type: undefined,
      existing: [],
      colon: false,
    });
  }
  const header = cards + "type: tile\r\n        ";
  assert.deepEqual(slot(header + "en¦ti\r\n        name: Hall"), {
    start: header.length,
    end: header.length + 4,
    word: "enti",
    type: "tile",
    existing: ["type", "name"],
    colon: false,
  });
});

test("quoted and plain existing keys use inner spans throughout real card layouts", () => {
  for (const layout of [
    "cards: [{type: button, 'na¦me': Hall}]",
    'header: {card: {type: button, "na¦me": Hall}}',
    "sidebar: {sections: [{cards: [{type: button, na¦me: Hall}]}]}",
    "cards: [{type: grid, cards: [{type: conditional, card: {type: button, na¦me: Hall}}]}]",
  ]) {
    const raw = "views: [{" + layout + "}]";
    const start = raw.indexOf("na¦me");
    assert.deepEqual(slot(raw), {
      start,
      end: start + 4,
      word: "name",
      type: "button",
      existing: ["type"],
      colon: true,
    });
  }
});

test("ignore custom or shared layouts, nested payloads, comments and values", () => {
  for (const suffix of [
    "ty¦pe: custom:widget",
    "type: custom:widget\n        en¦",
    "type: tile\n        name: Ha¦ll",
    "type: tile\n        # na¦",
    "type: tile\n        settings:\n          en¦",
    "type: tile\n        tap_action:\n          act¦",
    "type: tile\n        cards:\n          - ty¦",
    "type: entities\n        entities:\n          - ty¦",
    "type: markdown\n        content: |\n          na¦",
    "type: tile\n        <<: *base\n        na¦",
    "type: !secret kind\n        na¦",
    "&shared\n        type: tile\n        na¦",
    "type: tile\n        type: tile\n        na¦",
  ])
    assert.equal(slot(cards + suffix), undefined, suffix);
  assert.equal(slot("strategy: {}\n" + cards + "ty¦"), undefined);
  assert.equal(slot(cards.replace("cards:", "badges:") + "ty¦"), undefined);
});
