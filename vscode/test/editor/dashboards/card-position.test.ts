import assert from "node:assert/strict";
import test from "node:test";

import { cardPosition } from "../../../src/editor/dashboards/card-position.ts";

function inspect(source: string) {
  const text = source.replace("|", "");
  const slot = cardPosition(text, source.indexOf("|"));
  if (slot)
    return (
      text.slice(0, slot.start) +
      slot.prefix +
      "tile" +
      slot.suffix +
      text.slice(slot.end)
    );
}
test("card type edits preserve layout, quotes and trailing comments", () => {
  for (const layout of [
    "cards: [{type: 'ti|le'}]",
    "sections: [{type: grid, cards: [{type: 'ti|le'}]}]",
    "sidebar: {sections: [{cards: [{type: 'ti|le'}]}]}",
    "header: {card: {type: 'ti|le'}}",
    "cards: [{type: vertical-stack, cards: [{type: conditional, card: {type: 'ti|le'}}]}]",
    "cards: [{type: entity-filter, card: {type: 'ti|le'}}]",
  ]) {
    const yaml = "views: [{title: 👻, " + layout + "}]";
    assert.equal(inspect(yaml), yaml.replace("|", ""), layout);
  }
  const prefix = "views:\r\n  - cards:\r\n      - type:";
  assert.equal(inspect(prefix + "|"), prefix + " tile");
  assert.equal(inspect(prefix + " 'ti|"), prefix + " 'tile'");
  assert.equal(
    inspect(prefix + ' "ti|" # comment'),
    prefix + ' "tile" # comment',
  );
});
test("card type completion does not reinterpret arbitrary nested type keys", () => {
  for (const layout of [
    "type: ti|",
    "badges: [{type: ti|}]",
    "cards: [{type: heading, badges: [{type: ti|}]}]",
    "cards: [{type: entities, entities: [{type: ti|}]}]",
    "cards: [{type: picture-elements, elements: [{type: ti|}]}]",
    "cards: [{type: tile, tap_action: {action: perform-action, data: {type: ti|}}}]",
    "cards: [{type: tile, cards: [{type: ti|}]}]",
    "cards: [{type: custom:widget, cards: [{type: ti|}]}]",
    "type: custom:view, cards: [{type: ti|}]",
    "strategy: {}, cards: [{type: ti|}]",
    "sections: [{type: ti|}]",
    "sections: [{type: special, cards: [{type: ti|}]}]",
    "cards: &shared [{type: ti|}]",
    "cards: [{type: !secret ti|}]",
    "cards: [{type: '{{ ti| }}'}]",
    "cards: [{type: ti|, type: tile}]",
  ])
    assert.equal(inspect("views: [{" + layout + "}]"), undefined, layout);
});
