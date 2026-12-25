import assert from "node:assert/strict";
import test from "node:test";

import { applyEdits } from "../../../../src/editor/dashboards/live-preview/edits.ts";
import { Refusal } from "../../../../src/editor/dashboards/live-preview/refusal.ts";
import { readShown } from "../../../../src/editor/dashboards/live-preview/shown.ts";
import { namesIn } from "../../../../src/editor/dashboards/live-preview/sources.ts";
import { changeText } from "../../../../src/editor/dashboards/live-preview/text-change.ts";

const read = (text: string) => readShown(text, { file: false });

// The page hands back the whole dashboard, as it is after one change.
function change(text: string, edit: (config: any) => void) {
  const config = JSON.parse(JSON.stringify(read(text).root.value));
  edit(config);
  return applyEdits(text, changeText(text, read, config).edits);
}

const refused = (reason: string) => (error: unknown) =>
  error instanceof Refusal && error.reason === reason;

const board = `# Downstairs
title: "Home"  # shown on top

views:
  - title: Living
    path: living
    type: sections
    sections:
      - type: grid
        cards:
          # Above the couch
          - type: tile
            entity: 'light.couch'  # the big one

          # A note on its own.

          # By the door
          - type: tile
            entity: light.door
            name: Door
      # The garden is a mess
      - type: grid
        cards:
          - type: thermostat
            entity: climate.garden
`;

test("a card that moves to another section takes its text and comments along", () => {
  const moved = change(board, ({ views: [view] }) => {
    const [first, second] = view.sections;
    second.cards.unshift(first.cards.pop());
  });
  assert.equal(
    moved,
    board
      .replace(
        `          # By the door
          - type: tile
            entity: light.door
            name: Door
`,
        "",
      )
      .replace(
        `          - type: thermostat`,
        `          # By the door
          - type: tile
            entity: light.door
            name: Door
          - type: thermostat`,
      ),
  );
});

test("one option changes in its own quotes and leaves everything else", () => {
  assert.equal(
    change(board, ({ views: [view] }) => {
      view.sections[0].cards[0].entity = "light.lamp";
    }),
    board.replace("'light.couch'", "'light.lamp'"),
  );
  assert.equal(
    change(board, (config) => (config.title = "Our home")),
    board.replace('"Home"', '"Our home"'),
  );
});

test("options come and go without touching the lines around them", () => {
  assert.equal(
    change(board, ({ views: [view] }) => {
      const [couch, door] = view.sections[0].cards;
      couch.tap_action = { action: "none" };
      delete door.name;
    }),
    board
      .replace(
        "# the big one\n",
        "# the big one\n            tap_action:\n              action: none\n",
      )
      .replace("            name: Door\n", ""),
  );
});

test("adding, copying and deleting a card", () => {
  const added = change(board, ({ views: [view] }) =>
    view.sections[1].cards.push({ type: "markdown", content: "One\nTwo" }),
  );
  assert.equal(
    added,
    board +
      `          - type: markdown
            content: |-
              One
              Two
`,
  );

  const copied = change(board, ({ views: [view] }) =>
    view.sections[1].cards.push(view.sections[1].cards[0]),
  );
  assert.equal(
    copied,
    board +
      `          - type: thermostat
            entity: climate.garden
`,
  );

  const deleted = change(board, ({ views: [view] }) =>
    view.sections[0].cards.shift(),
  );
  assert.ok(!deleted.includes("couch"));
  assert.ok(deleted.includes("# A note on its own."), deleted);
  assert.ok(deleted.includes("# By the door"));

  const empty = change(board, ({ views: [view] }) =>
    view.sections[1].cards.pop(),
  );
  assert.match(empty, /garden is a mess\n {6}- type: grid\n {8}cards: \[\]\n$/);
  const filled = change(empty, ({ views: [view] }) =>
    view.sections[1].cards.push({ type: "map" }),
  );
  assert.match(filled, /cards:\n {10}- type: map\n$/);
});

test("a new card gets the blank line that the others have", () => {
  const text = `views:
  - cards:
      - type: map

      - type: button
`;
  assert.equal(
    change(text, ({ views: [view] }) =>
      view.cards.splice(1, 0, { type: "tile", entity: "light.a" }),
    ),
    `views:
  - cards:
      - type: map

      - type: tile
        entity: light.a

      - type: button
`,
  );
  assert.equal(
    change(text, ({ views: [view] }) => view.cards.unshift({ type: "tile" })),
    `views:
  - cards:
      - type: tile

      - type: map

      - type: button
`,
  );
  assert.equal(
    change(text, ({ views: [view] }) => view.cards.shift()),
    `views:
  - cards:
      - type: button
`,
  );
});

test("a card that moves and changes at once keeps its comments", () => {
  const text = `views:
  - type: sidebar
    cards:
      # Main
      - type: map
        entities: [zone.home]
      # Clock
      - type: clock
        time_format: "24"
        clock_size: large
`;
  const next = change(text, ({ views: [view] }) => {
    const [map, clock] = view.cards;
    view.cards = [{ ...clock, view_layout: { position: "sidebar" } }, map];
  });
  assert.equal(
    next,
    `views:
  - type: sidebar
    cards:
      # Clock
      - type: clock
        time_format: "24"
        clock_size: large
        view_layout:
          position: sidebar
      # Main
      - type: map
        entities: [zone.home]
`,
  );
});

test("lists without extra spaces, between brackets and with Windows line ends", () => {
  const text = `views:
- title: One
  badges: [light.a, light.b]
  cards:
  - type: entities
    entities: [light.a, {entity: light.b, name: B}]
`;
  const next = (value: string) =>
    change(value, ({ views: [view] }) => {
      view.badges.push({
        type: "entity",
        entity: "light.c",
        show_name: true,
      });
      view.cards[0].entities[1].name = "C";
      view.cards.push({ type: "grid", cards: [{ type: "map" }] });
    });
  const expected = `views:
- title: One
  badges: [light.a, light.b, {type: entity, entity: light.c, show_name: true}]
  cards:
  - type: entities
    entities: [light.a, {entity: light.b, name: C}]
  - type: grid
    cards:
    - type: map
`;
  assert.equal(next(text), expected);
  assert.equal(
    next(text.replaceAll("\n", "\r\n")),
    expected.replaceAll("\n", "\r\n"),
  );
  assert.equal(next(text.trimEnd()), expected.trimEnd());
});

test("the title of a section becomes a card once something stands above it", () => {
  const text = `views:
  - sections:
      - title: Lights
        # All of them
        cards:
          - type: tile
            entity: light.a
`;
  // The heading that Home Assistant makes of the title is not in the YAML.
  const [heading] = (read(text).root.value.views as any)[0].sections[0].cards;
  assert.deepEqual(heading, { type: "heading", heading: "Lights" });

  assert.equal(
    change(text, ({ views: [view] }) =>
      view.sections[0].cards.push({ type: "map" }),
    ),
    text + "          - type: map\n",
  );
  const next = change(text, ({ views: [view] }) =>
    view.sections[0].cards.unshift({ type: "map" }),
  );
  assert.ok(!next.includes("title:"));
  assert.ok(next.includes("# All of them"));
  assert.ok(next.indexOf("type: map") < next.indexOf("heading: Lights"), next);

  // A comment behind the title has nowhere to go.
  assert.throws(
    () =>
      change(text.replace("Lights", "Lights  # up here"), ({ views: [view] }) =>
        view.sections[0].cards.unshift({ type: "map" }),
      ),
    refused("unsafe"),
  );
});

test("an include or secret moves, and never changes", () => {
  const text = `views:
  - cards:
      # From another file
      - !include cards/lights.yaml
      - type: tile
        entity: !secret lamp
        name: Lamp
      - type: button
        tap_action: !include tap.yaml
`;
  const moved = change(text, ({ views: [view] }) =>
    view.cards.push(view.cards.shift()),
  );
  assert.equal(
    moved,
    text.replace(
      "      # From another file\n      - !include cards/lights.yaml\n",
      "",
    ) + "      # From another file\n      - !include cards/lights.yaml\n",
  );
  assert.ok(
    change(text, ({ views: [view] }) => (view.cards[1].name = "Desk")).includes(
      "entity: !secret lamp\n        name: Desk\n",
    ),
  );
  for (const edit of [
    (view: any) => (view.cards[0] = { type: "map" }),
    (view: any) => (view.cards[1].entity = "light.a"),
    (view: any) => (view.cards[2].name = "B"),
  ])
    assert.throws(
      () => change(text, ({ views: [view] }) => edit(view)),
      refused("elsewhere"),
    );
});

test("what an anchor shares is refused, not changed in two places", () => {
  const text = `views:
  - cards:
      - &lamp
        type: tile
        entity: light.a
      - *lamp
      - type: map
`;
  assert.throws(
    () => change(text, ({ views: [view] }) => (view.cards[1].entity = "x.y")),
    refused("elsewhere"),
  );
  assert.throws(
    () => change(text, ({ views: [view] }) => (view.cards[0].entity = "x.y")),
    Refusal,
  );
  assert.ok(
    change(text, ({ views: [view] }) => view.cards.pop()).includes("*lamp"),
  );
});

test("text over more lines stays a block, and words that are not text get quotes", () => {
  const text = `views:
  - cards:
      - type: markdown
        content: |
          # Hello
          World
        title: Hi
`;
  assert.equal(
    change(text, ({ views: [view] }) => {
      view.cards[0].content = "# Hello\nYou\n";
      view.cards[0].title = "on";
    }),
    text.replace("World", "You").replace("title: Hi", 'title: "on"'),
  );
});

test("only the earlier version with the card in it is read again, once", () => {
  const without = "views:\n  - cards:\n      - type: map\n";
  const shown = read(board);
  let reads = 0;
  const earlier = {
    text: board,
    names: namesIn(shown),
    again: () => (reads++, shown),
  };
  const later = {
    text: without,
    names: namesIn(read(without)),
    again: () => assert.fail("there is nothing in it"),
  };

  const config = structuredClone(read(without).root.value) as any;
  const { views } = structuredClone(shown.root.value) as any;
  const cards = [...views[0].sections[0].cards, { type: "clock" }];
  config.views[0].cards.push({ type: "vertical-stack", cards });
  const after = applyEdits(
    without,
    changeText(without, read, config, [later, earlier]).edits,
  );
  assert.match(after, /'light\.couch' {2}# the big one/);
  assert.match(after, /# By the door/);
  assert.equal(reads, 1);
});

test("a dashboard that starts with blank lines or a comment can change", () => {
  for (const above of ["\n", "\n\n", "\n# Mine\n", "# Mine\n\n"]) {
    const text = above + "title: Home\nviews:\n  - title: Hall\n";
    assert.equal(
      change(text, (config) => (config.title = "House")),
      text.replace("Home", "House"),
    );
    assert.equal(
      change(text, (config) => config.views.push({ title: "Attic" })),
      text + "  - title: Attic\n",
    );
  }
});
