import assert from "node:assert/strict";
import test from "node:test";

import { cardAt } from "../../../../src/editor/dashboards/editing/cards.ts";
import { cardTransfer } from "../../../../src/editor/dashboards/editing/transfer.ts";

const first = `views:
  - title: Main
    cards:
      # Front - door
      - type: tile # Keep
        entity: 'light.front'
        # More
`;
const second = `  - title: Hall
    sections:
      - type: grid
        title: Lights
        cards: [] # Empty
      - type: grid
        cards:
          - type: heading
            heading: Hello
`;
const moved = `          # Front - door
          - type: tile # Keep
            entity: 'light.front'
            # More
`;

test("move or copy to another section without mutating the shared card parse", () => {
  const text = first + second;
  const offset = text.indexOf("light.front");
  const source = cardAt(text, offset)!;
  const plan = cardTransfer(text, offset, source)!;
  assert.deepEqual(
    plan.destinations.map((d) => d.label),
    ["Hall › Lights", "Hall › Section 2"],
  );
  const move = plan.change(0, false)!;
  assert.equal(
    move.text,
    first.split("cards:")[0] +
      "cards: []\n" +
      second.replace(" [] # Empty\n", " # Empty\n" + moved),
  );
  assert.equal(move.cursor, move.text.indexOf("type: tile"));
  const copy = plan.change(1, true)!;
  assert.equal(copy.text, text + moved);
  assert.equal(copy.cursor, copy.text.lastIndexOf("type: tile"));
  assert.deepEqual(plan.change(0, false), move);
  assert.equal(source.list.items.length, 1);
  assert.equal(plan.change(-1, false), undefined);
});

test("move backwards to a missing masonry list with CRLF and no final newline", () => {
  const text = `views:
  - type: masonry
    title: Main # Front
  - sections:
      - cards:
          - type: tile
          - type: markdown
            content: |-
              First
              Second`.replaceAll("\n", "\r\n");
  const change = cardTransfer(text, text.indexOf("Second"))!.change(0, false)!;
  assert.equal(
    change.text,
    `views:
  - type: masonry
    title: Main # Front
    cards:
      - type: markdown
        content: |-
          First
          Second
  - sections:
      - cards:
          - type: tile`.replaceAll("\n", "\r\n"),
  );
  assert.equal(change.cursor, change.text.indexOf("type: markdown"));
});

test("respect layout precedence and only offer existing grid sections and available view layouts", () => {
  const text =
    first +
    `  - title: No layout
  - type: sections
    cards: []
  - type: custom:dashboard
    cards: []
  - panel: true
    cards:
      - type: tile
  - title: Generated
    strategy: {type: original-states}
    cards: []
  - cards: invalid
  - cards: [null]
  - title: Empty
    panel: true
    sections: []
  - title: Explicit
    type: masonry
    panel: true
    sections: []
    cards:
      - type: tile
  - title: Sidebar
    type: sidebar
  - title: Rooms
    cards: []
    sections:
      - type: custom:grid
      - type: grid
        title: Bedroom
      - title: Kitchen
        cards: []
    sidebar:
      sections:
        - title: Weather
`;
  const plan = cardTransfer(text, text.indexOf("tile"))!;
  assert.deepEqual(
    plan.destinations.map((d) => d.label),
    [
      "Empty",
      "Explicit",
      "Sidebar",
      "Rooms › Bedroom",
      "Rooms › Kitchen",
      "Rooms › Sidebar · Weather",
    ],
  );
  for (const [index, d] of plan.destinations.entries()) {
    const copy = plan.change(index, true);
    assert.ok(copy, d.label);
    assert.equal(copy.cursor, copy.text.lastIndexOf("type: tile # Keep"));
  }
});

test("move between sections of the same view and preserve flow lists", () => {
  const text =
    "views: [{sections: [{cards: [{type: tile}, {type: gauge}]}, {cards: []}]}]";
  const plan = cardTransfer(text, text.indexOf("tile"))!;
  const move = plan.change(0, false)!;
  assert.equal(
    move.text,
    "views: [{sections: [{cards: [{type: gauge}]}, {cards: [{type: tile}]}]}]",
  );
  assert.equal(move.cursor, move.text.indexOf("{type: tile}"));
});

test("guard against moving a scalar whose value would change at EOF", () => {
  const text =
    "views:\n- cards:\n  - type: markdown\n    content: |+\n      Today\n\n- cards: []";
  const plan = cardTransfer(text, text.indexOf("Today"))!;
  assert.equal(plan.change(0, false), undefined);
  assert.equal(plan.change(0, true), undefined);
});

test("ignore noncards, malformed YAML and inactive layouts", () => {
  for (const text of [
    first,
    first + second + "broken: [",
    first.replace("- type: tile", "- &a {type: tile}") + second,
    first.replace("cards:", "badges:") + second,
    first.replace("cards:", "type: sections\n    cards:") + second,
    first + "  - title: Only\n",
  ]) {
    assert.equal(cardTransfer(text, text.indexOf("tile")), undefined);
  }
});

test("keep inline list comments and allow empty lists on their own line", () => {
  const text =
    "views:\n- cards: # original\n  - type: tile\n- cards: # destination\n    []\n- cards: # more\n";
  const plan = cardTransfer(text, text.indexOf("tile"))!;
  assert.equal(
    plan.change(0, false)?.text,
    "views:\n- cards: [] # original\n- cards: # destination\n    - type: tile\n- cards: # more\n",
  );
  assert.equal(
    plan.change(1, false)?.text,
    "views:\n- cards: [] # original\n- cards: # destination\n    []\n- cards: # more\n    - type: tile\n",
  );
});

test("transfer from a sidebar section without emptying a nested stack", () => {
  const text =
    "views:\n- sidebar:\n    sections:\n      - cards:\n          - type: grid\n            cards:\n              - type: tile\n- cards: []\n";
  const child = cardTransfer(text, text.indexOf("tile"))!;
  assert.equal(child.canMove, false);
  assert.equal(child.change(0, false), undefined);
  assert.ok(child.change(0, true));
  const plan = cardTransfer(text, text.indexOf("grid"))!;
  assert.equal(
    plan.change(0, false)?.text,
    "views:\n- sidebar:\n    sections:\n      - cards: []\n- cards:\n    - type: grid\n      cards:\n        - type: tile\n",
  );
});

test("the sole card on a panel can be copied without emptying the panel", () => {
  const text =
    "views:\n- type: panel\n  cards:\n    - type: tile\n- cards: []\n";
  const plan = cardTransfer(text, text.indexOf("tile"))!;
  assert.equal(plan.canMove, false);
  assert.equal(plan.change(0, false), undefined);
  assert.equal(plan.change(0, true)?.text.split("type: tile").length, 3);
});
