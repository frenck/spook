import assert from "node:assert/strict";
import test from "node:test";

import { cardAt } from "../../../../src/editor/dashboards/editing/cards.ts";

const head = "views:\n  - sections:\n      - cards:\n";
const first =
  '          # Room\n          - type: tile # Light\n            entity: "light.hall"\n            # Keep this\n';
const second =
  "          # Forecast\n          - type: markdown\n            content: |-\n              Today\n              Tomorrow\n";
const text = head + first + "\n" + second;

function edited(
  source: string,
  needle: string,
  action: "up" | "down" | "duplicate",
) {
  const change = cardAt(source, source.indexOf(needle))?.edit(action);
  assert.ok(change);
  const result =
    source.slice(0, change.start) + change.text + source.slice(change.end);
  assert.match(result.slice(change.cursor), /^\{?type:/);
  return result;
}

test("moves adjacent cards with their comments and leaves separators intact", () => {
  assert.equal(
    edited(text, "- type: tile", "down"),
    head + second + "\n" + first,
  );
  assert.equal(edited(text, "Tomorrow", "up"), head + second + "\n" + first);
  assert.deepEqual(cardAt(text, text.indexOf("tile"))?.operations, [
    "duplicate",
    "down",
    "copy",
  ]);
  assert.deepEqual(cardAt(text, text.indexOf("Forecast"))?.operations, [
    "duplicate",
    "up",
    "copy",
  ]);
});

test("copies standalone YAML including comments, quoted strings, and scalar indentation", () => {
  assert.equal(
    cardAt(text, text.indexOf("light.hall"))?.copy(),
    '# Room\ntype: tile # Light\nentity: "light.hall"\n# Keep this\n',
  );
  assert.equal(
    cardAt(text, text.indexOf("markdown"))?.copy(),
    "# Forecast\ntype: markdown\ncontent: |-\n  Today\n  Tomorrow\n",
  );
});

test("duplicates a block while preserving CRLF and no newline at EOF", () => {
  const crlf = (value: string) => value.replaceAll("\n", "\r\n");
  assert.equal(
    edited(crlf(text.trimEnd()), "Tomorrow", "duplicate"),
    crlf((text + second).trimEnd()),
  );
});

test("targets the innermost stack without crossing lists", () => {
  const stack =
    "views:\n- cards:\n  - type: grid\n    cards:\n    - type: tile\n  - type: button\n";
  const tile = cardAt(stack, stack.indexOf("tile"));
  assert.deepEqual(tile?.operations, ["duplicate", "copy"]);
  assert.equal(tile?.edit("down"), undefined);
  assert.equal(
    edited(stack, "tile", "duplicate"),
    stack.replace("    - type: tile\n", "    - type: tile\n".repeat(2)),
  );
});

test("handles single line flow lists without rewriting other cards", () => {
  const flow = "views: [{cards: [{type: tile}, {type: button}]}]";
  assert.equal(
    edited(flow, "button", "up"),
    "views: [{cards: [{type: button}, {type: tile}]}]",
  );
  assert.equal(cardAt(flow, flow.indexOf("tile"))?.copy(), "{type: tile}");
});

test("declines a swap when a final newline changes block scalar content", () => {
  const source =
    "views:\n- cards:\n  - type: markdown\n    content: |+\n      Today\n\n  - type: tile";
  assert.equal(
    cardAt(source, source.indexOf("markdown"))?.edit("down"),
    undefined,
  );
});

test("rejects aliases, malformed YAML, badges, and unrelated cards keys", () => {
  for (const source of [
    "views: [{cards: [&a {type: tile}, *a]}]",
    "views: [{cards: [{type: tile}]",
    "views: [{badges: [{type: tile}]}]",
    "other: {cards: [{type: tile}]}",
  ]) {
    assert.equal(cardAt(source, source.indexOf("tile")), undefined);
  }
});

test("move and copy sidebar grid cards without crossing into the main grid", () => {
  const prefix = `views:
  - sections:
      - cards: [{type: button}]
    sidebar:
      sections:
        - type: grid
          cards:
`;
  const tile = "            - type: tile\n              entity: light.hall\n";
  const other = "            - type: markdown\n              content: Hello\n";
  const source = prefix + tile + other;
  const card = cardAt(source, source.indexOf("light.hall"));
  assert.deepEqual(card?.operations, ["duplicate", "down", "copy"]);
  assert.equal(card?.copy(), "type: tile\nentity: light.hall\n");
  assert.equal(edited(source, "tile", "down"), prefix + other + tile);
});

test("panel views allow copying their card and duplicating nested cards only", () => {
  for (const layout of ["type: panel", "panel: true"]) {
    const source = `views:
  - ${layout}
    cards:
      - type: vertical-stack
        cards:
          - type: tile
`;
    const stack = cardAt(source, source.indexOf("vertical-stack"))!;
    assert.deepEqual(stack.operations, ["copy"]);
    assert.equal(stack.edit("duplicate"), undefined);
    assert.equal(
      stack.copy(),
      "type: vertical-stack\ncards:\n  - type: tile\n",
    );
    assert.equal(
      edited(source, "tile", "duplicate"),
      source + "          - type: tile\n",
    );
  }
});

test("explicit view type takes precedence over legacy panel", () => {
  const source = "views: [{type: masonry, panel: true, cards: [{type: tile}]}]";
  assert.ok(cardAt(source, source.indexOf("tile"))?.edit("duplicate"));
});
