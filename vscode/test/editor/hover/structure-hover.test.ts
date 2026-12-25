import assert from "node:assert/strict";
import test from "node:test";

import { structureHover } from "../../../src/editor/hover/structure-hover.ts";

function hover(source: string, kind: "automation" | "script" = "automation") {
  const offset = source.indexOf("|");
  return structureHover(source.replace("|", ""), offset, kind)?.card;
}

test("hover distinguishes a legacy action list from the action in it", () => {
  assert.equal(
    hover("|action:\n  - action: light.turn_on")?.title,
    "Automation actions",
  );
  assert.equal(
    hover("actions:\n  - |action: light.turn_on")?.title,
    "Perform an action",
  );
  assert.equal(hover("actions:\n  - action|: light.turn_on"), undefined);
  assert.equal(hover("actions:\n  - action: |light.turn_on"), undefined);
});

test("hover returns exact ranges for quoted keys, flow collections and CRLF", () => {
  const text = "# 👻\r\n  sequence: [{ 'delay': 1 }]";
  const result = structureHover(text, text.indexOf("delay") + 1, "script");
  assert.ok(result);
  assert.equal(text.slice(result.start, result.end), "'delay'");
  assert.equal(result.card.docs, "/building-blocks/delay/");
});

test("nested keys reflect their own branch, repeat or condition", () => {
  const root =
    "actions:\n  - choose:\n      - conditions:\n          - condition: trigger\n            id: open\n        sequence:\n          - repeat:\n              until:\n                - condition: state\n              sequence: []";
  for (const [needle, title] of [
    ["conditions:", "Branch conditions"],
    ["id:", "Match trigger IDs"],
    ["sequence:\n", "Branch actions"],
    ["until:", "Repeat until"],
    ["sequence: []", "Repeated steps"],
  ])
    assert.equal(hover(root.replace(needle, "|" + needle))?.title, title);
  assert.equal(
    hover("triggers:\n  - trigger: state\n    |id: open")?.title,
    "Trigger ID",
  );
  assert.equal(hover("|id: open")?.title, "Automation ID");
});

test("script field metadata, wait options and return values have distinct meanings", () => {
  assert.match(
    hover("fields:\n  name:\n    |required: true", "script")!.description!,
    /runtime/,
  );
  assert.equal(
    hover(
      "sequence:\n  - stop: Complete\n    |response_variable: result",
      "script",
    )?.title,
    "Return a response",
  );
  assert.equal(
    hover(
      "sequence:\n  - wait_template: '{{ ready }}'\n    |timeout: 30",
      "script",
    )?.docs,
    "/building-blocks/wait_template/",
  );
});

test("ignore user data, comments, selector settings, malformed and ambiguous YAML", () => {
  for (const text of [
    "actions:\n  - action: notify.send_message\n    data:\n      |mode: x",
    "variables:\n  |alias: text",
    "# |mode: single",
    "description: >\n  |actions: []",
    "use_blueprint:\n  input:\n    |mode: single",
    "|mode: invalid\nmode: restart",
    "|actions: [",
    "|constructor: value",
    "|fields: {}",
  ])
    assert.equal(hover(text), undefined, text);
  assert.equal(
    hover(
      "fields:\n  room:\n    selector:\n      text:\n        |name: x",
      "script",
    ),
    undefined,
  );
});

test("target keys are scoped to targets and exclusion lists", () => {
  assert.equal(
    hover(
      "actions:\n  - action: light.turn_on\n    target:\n      exclude:\n        |area_id: study",
    )?.title,
    "Area IDs",
  );
  assert.equal(
    hover(
      "actions:\n  - action: light.turn_on\n    data:\n      target:\n        |area_id: study",
    ),
    undefined,
  );
  assert.equal(hover("trace:\n  |stored_traces: 3")?.title, "Stored traces");
});

test("do not follow aliases from action data or variables into step slots", () => {
  for (const text of [
    "variables:\n  config: &options\n    |action: light.turn_off\nactions: [*options]",
    "actions:\n  - action: notify.send_message\n    data: &options\n      |alias: Test\n  - *options",
    "actions:\n  - variables:\n      |sequence: []",
    "actions:\n  - action: notify.send_message\n    data:\n      |choose: []",
    "alias: 'Text |mode: single'",
    "actions: [ { action: light.turn_on, alias: |mdi:alarm } ]",
    "actions: [*|alias]",
    "actions: [] # |mode: single",
  ])
    assert.equal(hover(text), undefined, text);
  assert.equal(
    hover('actions: [{action: light.turn_on, "al|ias": name}]')?.title,
    "Label",
  );
});

test("a note says that Home Assistant keeps it and does nothing with it", () => {
  for (const text of [
    "actions:\n  - delay: 5\n    |note: Wait",
    "triggers:\n  - trigger: state\n    |note: Wait",
    "conditions:\n  - condition: state\n    |note: Wait",
    "actions:\n  - choose:\n      - |note: Wait\n        conditions: []",
  ])
    assert.match(hover(text)!.description!, /keeps the note.*does nothing/);
  assert.equal(hover("|note: Nowhere"), undefined);
});
