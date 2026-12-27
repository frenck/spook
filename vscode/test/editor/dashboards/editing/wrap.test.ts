import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  selectedCards,
  unwrapCards,
  visibilityLines,
  wrapCards,
} from "../../../../src/editor/dashboards/editing/wrap.ts";

const dashboard = `views:
  - cards:
      - type: tile
        entity: light.a
      - type: markdown
        content: |
          Hello

          there
      - type: tile
        entity: light.b
`;

function select(marked: string) {
  const from = marked.indexOf("¦");
  const text = marked.replaceAll("¦", "");
  const cards = selectedCards(
    text,
    from,
    Math.max(from, marked.lastIndexOf("¦") - 1),
  );
  return { text, cards };
}

function replaced(
  text: string,
  { start, end }: { start: number; end: number },
  by: string,
) {
  return text.slice(0, start) + by + text.slice(end);
}

test("cards go into a stack, and come out as they were", () => {
  const { text, cards } = select(
    dashboard
      .replace("- type: tile", "¦- type: tile")
      .replace("there", "there¦"),
  );
  const wrapped = replaced(text, cards!, wrapCards(cards!, "horizontal-stack"));
  const before = parse(text).views[0].cards;
  assert.deepEqual(parse(wrapped).views[0].cards, [
    { type: "horizontal-stack", cards: before.slice(0, 2) },
    before[2],
  ]);

  const { cards: stack } = select(
    wrapped.replace("horizontal-stack", "horizontal¦-stack"),
  );
  assert.equal(replaced(wrapped, stack!, unwrapCards(wrapped, stack!)!), text);
});

test("only a stack can be taken apart", () => {
  const { text, cards } = select(dashboard.replace("light.a", "light¦.a"));
  assert.equal(unwrapCards(text, cards!), undefined);
});

test("a stack takes nothing along that somebody wrote", () => {
  const marked = `views:
  - cards:
      - type: vertical¦-stack
        title: Hall
        cards:
          # Keep this with the tile
          # and this
          - type: tile
            entity: light.a # the big one
          # Below it
          - type: tile
            entity: light.b
`;
  const { text, cards } = select(marked);
  assert.equal(
    replaced(text, cards!, unwrapCards(text, cards!)!),
    `views:
  - cards:
      # Keep this with the tile
      # and this
      - type: tile
        entity: light.a # the big one
      # Below it
      - type: tile
        entity: light.b
`,
  );

  // There is no place for these without the stack.
  for (const [from, to] of [
    ["title: Hall", "visibility: [{ condition: user, users: [owner] }]"],
    ["title: Hall", "option_of_a_custom_card: 1"],
    ["title: Hall", "title: Hall # everybody sees this"],
    ["cards:\n          #", "cards: # two of them\n          #"],
  ]) {
    const other = select(marked.replace(from, to));
    assert.equal(unwrapCards(other.text, other.cards!), undefined, to);
  }
});

test("a panel keeps its one card", () => {
  const { text, cards } = select(
    "views:\n  - type: panel\n    cards:\n      - type: grid¦\n        cards:\n          - type: tile\n            entity: a.a\n          - type: tile\n            entity: a.b\n",
  );
  assert.ok(cards?.single);
  assert.equal(unwrapCards(text, cards), undefined);
});

test("a card can get its first condition", () => {
  const { text, cards } = select(dashboard.replace("light.a", "light¦.a"));
  const added = replaced(
    text,
    { start: cards!.end, end: cards!.end },
    visibilityLines(cards!) + "state",
  );
  assert.deepEqual(parse(added).views[0].cards[0], {
    type: "tile",
    entity: "light.a",
    visibility: [{ condition: "state" }],
  });
  const { cards: again } = select(added.replace("light.a", "light¦.a"));
  assert.equal(visibilityLines(again!), undefined);
});
