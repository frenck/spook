import assert from "node:assert/strict";
import test from "node:test";

import { visibilityPosition } from "../../../../src/editor/dashboards/visibility/position.ts";

function inspect(source: string) {
  const offset = source.indexOf("¦");
  const text = source.replace("¦", "");
  const result = visibilityPosition(text, offset);
  if (!result) return;
  const { start, end, ...context } = result;
  assert.equal(text.slice(start, end), context.word);
  return context;
}

const card =
  "views:\r\n  - title: 🌙\r\n    cards:\r\n      - type: button\r\n        ";
const row = card + "visibility:\r\n          - ";
const next = "\r\n            ";

test("recognize new rows, incomplete keys and blank lines at the row indentation", () => {
  for (const word of ["", "con"]) {
    assert.deepEqual(inspect(row + word + "¦"), {
      kind: "key",
      word,
      colon: false,
      quote: "",
      existing: [],
    });
  }
  assert.deepEqual(inspect(row + "condition: screen" + next + "¦ # here"), {
    kind: "key",
    word: "",
    colon: false,
    quote: "",
    condition: "screen",
    existing: ["condition"],
  });
  assert.deepEqual(inspect(row + "{condition: time, bef¦}"), {
    kind: "key",
    word: "bef",
    colon: false,
    quote: "",
    condition: "time",
    existing: ["condition"],
  });
});

test("hover targets the complete key or type inside quotes", () => {
  for (const quote of ["", "'", '"']) {
    assert.deepEqual(
      inspect(
        row +
          quote +
          "me¦dia_query" +
          quote +
          ": '(min-width: 700px)'" +
          next +
          "condition: screen",
      ),
      {
        kind: "key",
        word: "media_query",
        quote,
        colon: true,
        condition: "screen",
        existing: ["condition"],
      },
    );
    assert.deepEqual(
      inspect(
        row +
          '{"condition": ' +
          quote +
          "nu¦meric_state" +
          quote +
          ", below: 10}",
      ),
      {
        kind: "type",
        word: "numeric_state",
        quote,
        colon: false,
        condition: "numeric_state",
        existing: ["condition", "below"],
      },
    );
  }
  for (const value of ["¦", " ¦", " ¦ # note", " '¦'"])
    assert.equal(inspect(row + "condition:" + value)?.kind, "type");
});

test("state shorthand, conditional cards and nested section checks identify the owning entity", () => {
  assert.deepEqual(
    inspect(row + "entity: light.hall" + next + "state_not: 'o¦ff' # keep"),
    {
      kind: "state",
      word: "off",
      quote: "'",
      colon: false,
      entity: "light.hall",
      existing: ["entity", "state_not"],
    },
  );
  const condition = "{condition: state, entity_id: light.hall, state: ¦}";
  for (const text of [
    card.replace("button", "conditional") + "conditions: [" + condition + "]",
    "views: [{sections: [{type: grid, visibility: [" + condition + "]}]}]",
    "views: [{sidebar: {sections: [{visibility: [" + condition + "]}]}}]",
    row +
      "condition: or" +
      next +
      "conditions: [{condition: and, conditions: [{condition: not, conditions: [" +
      condition +
      "]}]}]",
  ]) {
    const position = inspect(text);
    assert.equal(position?.kind, "state", text);
    assert.equal(position?.entity, "light.hall");
    assert.equal(position?.condition, "state");
  }
});

test("state lists report only the other state literals in the same list", () => {
  for (const name of ["state", "state_not"]) {
    for (const list of [
      "[on, 'o¦ff', unavailable]",
      next + "  - on" + next + "  - 'o¦ff'" + next + "  - unavailable",
    ]) {
      const result = inspect(
        row + "entity: light.hall" + next + name + ": " + list,
      );
      assert.equal(result?.word, "off");
      assert.deepEqual(result?.existingStates, ["on", "unavailable"]);
      assert.deepEqual(result?.existing, ["entity", name]);
    }
    const empty = inspect(
      row + "entity: light.hall" + next + name + ": [on, ¦]",
    );
    assert.equal(empty?.kind, "state");
    assert.deepEqual(empty?.existingStates, ["on"]);
  }
});

test("never offer entity states for uncertain, dynamic or attribute comparisons", () => {
  for (const text of [
    "state: ¦",
    "entity: [light.hall], state: ¦",
    "entity: light.hall, entity_id: light.desk, state: ¦",
    "entity: light.hall, entity: light.desk, state: ¦",
    "entity: light.hall, attribute: brightness, state: ¦",
    "entity: light.hall, state: ¦, state_not: off",
    "entity: light.hall, condition: numeric_state, state: ¦",
    "entity: !secret key, state: ¦",
    "entity: &key light.hall, state: ¦",
    'entity: "{{ helper }}", state: ¦',
    "entity: light.hall, state: [!secret key, ¦]",
    "entity: light.hall, state: &values [on, ¦]",
    "entity: light.hall, state: !secret o¦",
    "entity: light.hall, state: '{{ val¦ue }}'",
  ])
    assert.equal(inspect(row + "{" + text + "}"), undefined, text);
});

test("skip comments, tagged rows, opaque layouts and arbitrary lookalike keys", () => {
  for (const source of [
    row + "condition: state # con¦",
    row + "'con¦'",
    row + '"con¦',
    row + '"condition¦: state',
    row + "condition: !secret s¦",
    row + "!include con¦",
    row + "&row {condition: st¦}",
    row + "{<<: *defaults, condition: st¦}",
    row + "condition: state" + next + "data: {condition: st¦}",
    card + "content: |\n          visibility:\n            - condition: st¦",
    card + "conditions: [{condition: st¦}]",
    row.replace("button", "custom:panel") + "con¦",
    row.replace("title: 🌙", "strategy: {}") + "con¦",
    "strategy: {}\n" + row + "con¦",
    "conditions:\n  - condition: st¦",
  ])
    assert.equal(inspect(source), undefined, source);
});

test("attribute values use the literal entity on their own state or numeric row", () => {
  for (const condition of ["state", "numeric_state"]) {
    assert.deepEqual(
      inspect(
        row +
          `{condition: ${condition}, attribute: "bri¦ghtness", entity: light.hall}`,
      ),
      {
        kind: "attribute",
        entity: "light.hall",
        existing: ["condition", "attribute", "entity"],
        condition,
        quote: '"',
        word: "brightness",
        colon: false,
      },
    );
  }
  assert.equal(
    inspect(
      row +
        "entity_id: sensor.hall" +
        next +
        "state: off" +
        next +
        "attribute: ¦ # note",
    )?.kind,
    "attribute",
  );
});

test("weekdays distinguish a new list from an item being edited inside a list", () => {
  for (const value of ["¦", "mo¦"]) {
    const position = inspect(
      row + "condition: time" + next + "weekdays: " + value,
    );
    assert.equal(position?.kind, "option");
    assert.equal(position?.field, "weekdays");
    assert.equal(position?.existingStates, undefined);
  }
  for (const list of [
    "[mon, 'w¦ed', fri]",
    next + "  - mon" + next + "  - 'w¦ed'" + next + "  - fri",
  ]) {
    const result = inspect(
      row + "condition: time" + next + "weekdays: " + list,
    );
    assert.deepEqual(result, {
      kind: "option",
      field: "weekdays",
      condition: "time",
      existing: ["condition", "weekdays"],
      word: "wed",
      quote: "'",
      colon: false,
      existingStates: ["mon", "fri"],
    });
  }
  assert.deepEqual(
    inspect(row + "{condition: time, weekdays: [¦]}")?.existingStates,
    [],
  );
});

test("location options distinguish match mode and away", () => {
  for (const [field, word] of [
    ["away", "tr"],
    ["match_mode", "active_"],
  ]) {
    const result = inspect(
      row + "condition: location" + next + field + ": " + word + "¦ # here",
    );
    assert.deepEqual(result, {
      kind: "option",
      field,
      word,
      condition: "location",
      quote: "",
      colon: false,
      existing: ["condition", field],
    });
  }
});

test("attribute and option probes skip dynamic references, conflicting fields and incorrect shapes", () => {
  for (const text of [
    "condition: state, attribute: ¦",
    "condition: state, entity: !secret id, attribute: ¦",
    "condition: state, entity: light.one, entity_id: light.two, attribute: ¦",
    "condition: state, entity: light.one, attribute: !secret a¦",
    "condition: screen, entity: light.one, attribute: ¦",
    "condition: location, weekdays: [¦]",
    "condition: location, locations: [home], match_mode: ¦",
    "condition: location, away: !include t¦",
    "condition: time, weekday: [¦]",
    "condition: time, weekdays: &days [mon, ¦]",
    "condition: time, weekdays: [!secret day, ¦]",
    "condition: time, away: ¦",
  ])
    assert.equal(inspect(row + "{" + text + "}"), undefined, text);
});
