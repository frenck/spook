import assert from "node:assert/strict";
import test from "node:test";

import { triggerBranches } from "../../../../src/editor/automations/branches/plan.ts";

// ¦ marks the cursor.
function apply(marked: string) {
  const text = marked.replace("¦", "");
  return triggerBranches(text, marked.indexOf("¦"))?.reduce(
    (result, { start, end, text }) =>
      result.slice(0, start) + text + result.slice(end),
    text,
  );
}

const triggers = `triggers:
  - trigger: state
    entity_id: binary_sensor.hall
    to: "on"
  - trigger: su¦n # Every day
    event: sunset
  - trigger: time
    at: "10:00"
    id: "on"
`;

test("every trigger gets an ID and a branch above the steps", () => {
  assert.equal(
    apply(triggers + "actions:\n  - delay: 1\n"),
    `triggers:
  - trigger: state
    id: hall_on
    entity_id: binary_sensor.hall
    to: "on"
  - trigger: sun # Every day
    id: sun_sunset
    event: sunset
  - trigger: time
    at: "10:00"
    id: "on"
actions:
  - choose:
      - conditions:
          - condition: trigger
            id: hall_on
        sequence: []
      - conditions:
          - condition: trigger
            id: sun_sunset
        sequence: []
      - conditions:
          - condition: trigger
            id: "on"
        sequence: []
  - delay: 1
`,
  );
});

test("an automation without steps works as well", () => {
  assert.match(apply(triggers + "actions: []\n")!, /actions:\n {2}- choose:\n/);
  assert.match(apply(triggers + "actions:\n")!, /actions:\n {2}- choose:\n/);
});

test("a trigger that is handled already keeps its ID", () => {
  const steps = `actions:
  - if:
      - condition: trigger
        id: "1"
    then: []
`;
  const result = apply(triggers + steps)!;
  assert.ok(!result.includes("sun_sunset"));
  assert.match(result, /id: hall_on\n {8}sequence/);
});

test("one trigger, or a cursor somewhere else, has nothing to branch", () => {
  const one = "triggers:\n  - trigger: s¦un\n    event: sunset\nactions: []\n";
  assert.equal(apply(one), undefined);
  const away = triggers.replace("¦", "") + "actions:\n  - delay: ¦1\n";
  assert.equal(apply(away), undefined);
});
