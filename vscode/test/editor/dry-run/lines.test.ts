import assert from "node:assert/strict";
import test from "node:test";

import { nodeAt, stepName } from "../../../src/editor/dry-run/config-path.ts";
import { problemSpan, stepSpan } from "../../../src/editor/dry-run/lines.ts";

const text = `alias: Hallway
triggers: []
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
  - if:
      - condition: state
        entity_id: light.stairs
        state: "on"
    then:
      - delay: 5
`;
const at = (now: string, path: string, asked = text) => {
  const span = stepSpan(asked, now, "automation", path);
  return span && now.slice(span.start, span.end).trim();
};

test("a step is found, however deep it is", () => {
  assert.match(at(text, "action/0")!, /^- action: light\.turn_on/);
  assert.equal(at(text, "action/1/then/0"), "- delay: 5");
  assert.match(at(text, "action/1/if/condition/0")!, /^- condition: state/);
});

test("in changed text a step is only found when it is still the same one", () => {
  const longer = text.replace("alias: Hallway", "alias: Hallway\nmode: single");
  assert.equal(at(longer, "action/1/then/0"), "- delay: 5");

  const before = text.replace("actions:\n", "actions:\n  - delay: 1\n");
  assert.equal(at(before, "action/0"), undefined);
  assert.equal(at(text.replace("delay: 5", "delay: 6"), "action/1"), undefined);
  assert.equal(at("alias: [", "action/0"), undefined);
});

test("what is wrong is found by the names in the YAML, also the older ones", () => {
  const span = problemSpan(text, ["actions", 1, "then", 0]);
  assert.equal(text.slice(span!.start).trim(), "- delay: 5");
  const older = text.replace("actions:", "action:");
  const found = problemSpan(older, ["actions", 0, "target"]);
  assert.match(older.slice(found!.start, found!.end), /target|entity_id/);
});

test("a step has its own name, or else its number", () => {
  const config = {
    actions: [
      { alias: "Lamp", action: "light.turn_on" },
      { if: [{ condition: "state" }], then: { alias: "Rest", delay: 5 } },
    ],
  };
  assert.equal(stepName(config, "action/0", String), "Lamp");
  // One item can be written without its list.
  assert.equal(stepName(config, "action/1/then/0", String), "Rest");
  assert.deepEqual(nodeAt(config, "action/1/if/condition/0"), {
    condition: "state",
  });
  assert.equal(
    stepName({}, "action/4/choose/1/sequence/0", String),
    "Step 5.2.1",
  );
  const inScript = "action/0/script.wake/sequence/2";
  assert.equal(
    stepName(config, inScript, () => "Wake up"),
    "Step 3 of the script Wake up",
    "the step at the same place in this file is another one",
  );
  assert.equal(nodeAt(config, "action/9/then/0"), undefined);
});
