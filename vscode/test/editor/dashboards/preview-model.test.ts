import assert from "node:assert/strict";
import test from "node:test";

import { previewModel } from "../../../src/editor/dashboards/preview-model.ts";
import { previewPage } from "../../../src/editor/dashboards/preview-page.ts";

test("the selected view limits live readings and respects nested sections and labels", () => {
  const text = `title: Demo
views:
  - title: Welcome
    cards:
      - type: tile
        entity: light.entry
  - title: Upstairs
    badges: [sensor.lux]
    sections:
      - type: grid
        cards:
          - type: horizontal-stack
            cards:
              - type: entities
                entities:
                  - sensor.lux
                  - entity: light.bedroom
                    name: Lamp
              - type: markdown
                content: Hello
`;
  const view = previewModel(text, text.indexOf("Lamp"));
  assert.equal(view.index, 1);
  assert.deepEqual(view.tabs, ["Welcome", "Upstairs"]);
  assert.deepEqual(view.ids, ["sensor.lux", "light.bedroom"]);
  const stack = view.cards[1].children![0];
  assert.equal(stack.children![0].children![1].title, "Lamp");
  assert.equal(stack.children![1].text, "Hello");
  assert.deepEqual(previewModel(text, text.length, 0).ids, ["light.entry"]);
});
test("unsupported cards and sensitive options have no side effects or live subscriptions", () => {
  const model = previewModel(
    `views:
  - cards:
      - type: custom:broken
        entity: sensor.private
        cards:
          - type: light
            entity: light.private
      - type: iframe
        url: https://example.test/private
      - type: button
        entity: switch.kitchen
        tap_action:
          action: perform-action
          data:
            value: private
      - type: markdown
        content: !secret private
      - type: entity
        entity: !secret private
`,
    0,
  );
  assert.deepEqual(model.ids, ["switch.kitchen"]);
  assert.equal(model.cards[0].kind, "unsupported");
  assert.equal(model.cards[1].kind, "unsupported");
  assert.doesNotMatch(JSON.stringify(model), /private/);
  assert.match(previewPage(), /base-uri 'none'/);
  assert.match(previewPage(), /form-action 'none'/);
  assert.match(previewPage(), /default-src 'none'/);
  assert.doesNotMatch(previewPage(), /innerHTML|eval\(/);
});
test("reject malformed, generated or oversized views", () => {
  for (const text of [
    "views: [",
    "strategy: {}",
    "views: []",
    " ".repeat(512001),
    "views:\n - cards:\n" + "   - type: markdown\n".repeat(301),
  ])
    assert.throws(() => previewModel(text, 0));
});

test("the preview bounds tabs, generated section stacks and badge groups", () => {
  const tabs = "views:\n" + "  - {}\n".repeat(300);
  assert.equal(previewModel(tabs, 0).tabs.length, 300);
  assert.throws(() => previewModel(tabs + "  - {}\n", 0), /size limit/);
  const sections = "views:\n  - sections:\n" + "      - {}\n".repeat(300);
  assert.equal(previewModel(sections, 0).cards.length, 300);
  assert.throws(() => previewModel(sections + "      - {}\n", 0), /300 cards/);
  assert.throws(
    () =>
      previewModel(
        "views:\n  - badges:\n" + "      - sensor.test\n".repeat(300),
        0,
      ),
    /300 cards/,
  );
});

test("the chosen view keeps its name when views move, and its place when it is renamed", () => {
  const views = (...names: string[]) =>
    "views:\n" + names.map((name) => `  - title: ${name}\n`).join("");
  const at = (text: string) => previewModel(text, 0, 1, "Kitchen").index;
  assert.equal(at(views("Hall", "Kitchen", "Attic")), 1);
  assert.equal(at(views("New", "Hall", "Kitchen", "Attic")), 2);
  assert.equal(at(views("Hall", "Kitche", "Attic")), 1);
  assert.equal(at(views("Kitchen", "Kitchen")), 1);
  assert.equal(at(views("Hall")), 0);
});
