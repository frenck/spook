import assert from "node:assert/strict";
import test from "node:test";
import { sections } from "../../../src/editor/configuration/sections.ts";
import {
  configurationTriggers,
  triggerAt,
  triggerCard,
  triggerGroups,
  triggerProblem,
  triggerOptions,
} from "../../../src/editor/automations/trigger-groups.ts";
import { triggerIds } from "../../../src/editor/automations/trigger-ids.ts";
import { platformPosition } from "../../../src/editor/completion/platform-position.ts";

const source = `triggers:
  - trigger: event
    id: motion
    alias: Front door
    enabled: false
  - trigger: state
    id: motion
    alias: Hallway
  - trigger: time
  - trigger: sun
    id: parked
    enabled: false
conditions:
  - condition: trigger
    id: `;

test("show all members of a trigger group and distinguish missing from disabled", () => {
  const entries = triggerIds(source + "[motion, parked, lost]");
  assert.ok(entries);
  const groups = triggerGroups(entries);
  const motion = groups.get("motion")!;
  assert.equal(triggerProblem(motion), undefined);
  assert.match(triggerProblem(groups.get("parked")!)!, /disabled/);
  assert.match(triggerProblem(groups.get("lost")!)!, /No trigger/);
  const card = triggerCard(motion);
  assert.equal(card.value, "2 triggers");
  assert.match(
    card.description!,
    /Front door \(disabled\) · Hallway · 1 condition reference/,
  );
});

test("suggest a group once and skip IDs already present in flow and block lists", () => {
  for (const [draft, expected] of [
    ["|", ["motion", '"2"', "parked"]],
    ["[motion, |]", ['"2"', "parked"]],
    ["['motion', '2|']", ["2", "parked"]],
    ["\n      - 2\n      - |", ["motion", "parked"]],
  ] as const) {
    const text = source + draft.replace("|", "");
    const position = platformPosition(text, source.length + draft.indexOf("|"));
    assert.ok(position?.kind === "option" && position.triggerIds, draft);
    const options = triggerOptions(
      position.triggerIds,
      text[position.start - 1],
    );
    assert.deepEqual(
      options.map((item) => item.insertText),
      expected,
    );
    const group = options.find((item) => item.label === "motion");
    if (group) assert.match(group.filterText, /Hallway/);
  }
});

test("bind repeated trigger IDs only within the package automation under the cursor", () => {
  const text = `automation:
  - triggers: [{trigger: state, id: motion}]
    conditions: [{condition: trigger, id: sunset}]
homeassistant:
  packages:
    kitchen:
      automation evening:
        - alias: 🌙
          triggers:
            - triggers:
                - trigger: sun
                  id: 'sunset'
                - trigger: event
                  id: sunset
            - trigger: time
          conditions: [{condition: trigger, id: [sunset, 2, motion]}]
      script:
        bad:
          sequence: [{condition: trigger, id: sunset}]
`.replaceAll("\n", "\r\n");
  const scopes = configurationTriggers(sections(text, undefined));
  const missing = triggerAt(scopes, text.indexOf("sunset"));
  assert.ok(missing);
  assert.match(triggerProblem(missing.group)!, /No trigger/);
  const group = triggerAt(scopes, text.indexOf("sunset, 2"))?.group;
  assert.ok(group);
  assert.deepEqual(
    group.definitions.map(({ start, end }) => text.slice(start, end)),
    ["'sunset'", "sunset"],
  );
  assert.equal(group.references.length, 1);
  const implicit = triggerAt(scopes, text.indexOf("2, motion"))?.group;
  assert.equal(implicit?.definitions[0].start, text.indexOf("time"));
  assert.equal(triggerAt(scopes, text.indexOf("time")), undefined);
  assert.equal(triggerAt(scopes, text.lastIndexOf("sunset")), undefined);
});

test("ignore indirect trigger IDs without hiding valid sibling automations", () => {
  for (const id of [
    "'{{ dynamic }}'",
    "!secret name",
    "!include id.yaml",
    "&anchor motion",
  ]) {
    const text = `- triggers: [{trigger: state, id: ${id}}]
  conditions: [{condition: trigger, id: missing}]
- triggers: [{trigger: event, id: good}]
  conditions: [{condition: trigger, id: good}]`;
    const scopes = configurationTriggers(sections(text, "automation"));
    assert.equal(triggerAt(scopes, text.indexOf("missing")), undefined);
    assert.equal(
      triggerAt(scopes, text.lastIndexOf("good"))?.group.definitions.length,
      1,
    );
    assert.deepEqual(configurationTriggers(sections(text, "script")), []);
  }
});
