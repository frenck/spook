import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { cardOptionPosition } from "../../../../src/editor/dashboards/card-options/position.ts";

function find(card: string) {
  const text =
    "views:\r\n  - cards:\r\n      - " + card.replaceAll("\n", "\r\n        ");
  return cardOptionPosition(text.replace("|", ""), text.indexOf("|"));
}

test("replace the exact option, retaining string quotes and removing boolean quotes", () => {
  for (const [type, field, word, wanted] of [
    ["tile", "hide_state", "'t|rue'", false],
    ["clock", "time_format", "2|", "24"],
    ["calendar", "initial_view", "'da|yGridMonth'", "listWeek"],
    ["map", "show_all", "|", true],
    ["calendar", "initial_view", "'li|", "listWeek"],
  ] as const) {
    const text = `views: [{cards: [{type: ${type}, ${field}: ${word}}]}] # keep`;
    const raw = text.replace("|", "");
    const result = cardOptionPosition(raw, text.indexOf("|"))!.options.find(
      (item) => item.label === String(wanted),
    )!;
    const changed =
      raw.slice(0, result.start) + result.insertText + raw.slice(result.end);
    assert.equal(parse(changed).views[0].cards[0][field], wanted);
    if (word.startsWith("'") && typeof wanted === "string")
      assert.ok(changed.includes("'" + wanted + "'"));
  }
});

test("offer only unused options in lists and start a list on an empty value", () => {
  for (const list of ["[bar, p|]", "\n  - bar\n  - |"]) {
    assert.deepEqual(
      find("type: energy-devices-graph\nmodes: " + list)?.options.map(
        (item) => item.insertText,
      ),
      ["pie"],
    );
  }
  assert.deepEqual(
    find("type: energy-devices-graph\nmodes:|")?.options.map(
      (item) => item.insertText,
    ),
    [" [bar]", " [pie]"],
  );
  assert.ok(
    !find("type: statistics-graph\nstat_types: [min, |]")?.options.some(
      (item) => item.label === "min",
    ),
  );
});

test("card options require an actual field on a known card", () => {
  for (const body of [
    "type: custom:tile\nhide_state: |",
    "type: tile\n# hide_state: |",
    "type: tile\nhide_state: !secret |",
    "type: tile\nname: 'hide_state: |'",
    "type: tile\nhide_state: '{{ tr| }}'",
    "type: tile\ntap_action:\n  hide_state: |",
    "type: light\nhide_state: |",
    "type: tile\nstrategy: {}\nhide_state: |",
    "type: tile\nhide_state: &value |",
    "type: tile\nhide_state: [|]",
  ])
    assert.equal(find(body), undefined, body);
  assert.equal(
    find("type: grid\ncards:\n  - hide_state: |\n    type: tile")?.type,
    "tile",
  );
});
