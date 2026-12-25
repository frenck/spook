import assert from "node:assert/strict";
import test from "node:test";

import {
  configurationTriggers,
  triggerAlternatives,
  triggerAt,
  triggerCard,
  triggerGroups,
  triggerOptions,
  triggerProblem,
} from "../../../src/editor/automations/trigger-groups.ts";
import { triggerIds } from "../../../src/editor/automations/trigger-ids.ts";
import { triggerLocations } from "../../../src/editor/automations/trigger-navigation.ts";
import { platformPosition } from "../../../src/editor/completion/platform-position.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";
import { useDutch } from "../../dutch.ts";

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

test("linked action data secrets preserve trigger navigation and unreachable ID warnings", () => {
  const text = `- triggers: [{trigger: event, event_type: door, id: door}]
  conditions: [{condition: trigger, id: [door, lost]}]
  actions:
    - action: notify.send_message
      data:
        message: !secret message
        details: [!secret recipient]
`;
  const scopes = configurationTriggers(sections(text, "automation"));
  const definitions = triggerLocations(
    scopes,
    text.indexOf("[door") + 1,
    "definition",
  );
  assert.deepEqual(
    definitions?.map((entry) => entry.start),
    [text.indexOf("door}")],
  );
  const missing = triggerAt(scopes, text.indexOf("lost"));
  assert.ok(missing);
  assert.match(triggerProblem(missing.group)!, /No trigger/);
  for (const ambiguous of [
    text.replace("id: door", "id: !secret trigger_id"),
    text.replace("[door, lost]", "[!secret condition_id, lost]"),
    text.replace("message: !secret message", "message: !include data.yaml"),
    text.replace("!secret message", "&message !secret message"),
    text.replace("action: notify.send_message", "variables: {}"),
  ]) {
    const [scope] = configurationTriggers(sections(ambiguous, "automation"));
    assert.deepEqual(scope.entries, [], ambiguous);
  }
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

test("fix disabled and missing IDs with reachable groups absent from the same condition", () => {
  const entries = triggerIds(
    source + "[parked, 2]\n  - condition: trigger\n    id: [motion, missing]",
  );
  assert.ok(entries);
  const groups = triggerGroups(entries);
  function options(id: string) {
    return triggerAlternatives(groups, groups.get(id)!.references[0]).map(
      (group) => group.id,
    );
  }
  assert.deepEqual(options("parked"), ["motion"]);
  assert.deepEqual(options("missing"), ["2"]);
  assert.deepEqual(options("motion"), []);
  assert.deepEqual(options("2"), []);
});

test("interpret literal enabled options like Home Assistant and leave templates unresolved", () => {
  const entries = triggerIds(`triggers:
  - trigger: event
    enabled: " OFF "
  - trigger: state
    id: shared
    enabled: 0
  - trigger: sun
    id: shared
    enabled: no
  - trigger: time
    enabled: "{{ dynamic }}"
conditions:
  - condition: trigger
    id: [0, shared, 3]
actions:
  - enabled: "Disable"
    if:
      - condition: trigger
        id: missing
    then: []
`);
  assert.ok(entries);
  const groups = triggerGroups(entries);
  assert.match(triggerProblem(groups.get("0")!)!, /disabled/);
  assert.match(triggerProblem(groups.get("shared")!)!, /disabled/);
  assert.equal(triggerProblem(groups.get("3")!), undefined);
  const inactive = groups.get("missing")!.references[0];
  assert.equal(inactive.disabled, true);
  assert.deepEqual(triggerAlternatives(groups, inactive), []);
});

test("do not suggest secret names or include paths as literal trigger IDs", () => {
  for (const value of ["!secret door", "!include id.yaml"]) {
    const text = source.replace("id: motion", "id: " + value);
    const position = platformPosition(text, text.length);
    assert.ok(position?.kind === "option");
    assert.deepEqual(position.triggerIds, []);
  }
});

test("resolve shared and automatic IDs inside bare parallel sequences", () => {
  const text =
    source.slice(0, source.indexOf("conditions:")) +
    `actions:
  - parallel:
      - - if:
            - condition: trigger
              id: [motion, lost]
          then: []
      - sequence:
          - condition: trigger
            id: 2
`;
  const entries = triggerIds(text);
  assert.ok(entries);
  const groups = triggerGroups(entries);
  assert.equal(groups.get("motion")?.references.length, 1);
  assert.equal(groups.get("2")?.references.length, 1);
  assert.match(triggerProblem(groups.get("lost")!)!, /No trigger/);
  const position = platformPosition(text, text.indexOf("lost"));
  assert.ok(position?.kind === "option" && position.triggerIds);
  assert.deepEqual(
    position.triggerIds.map((item) => item.id),
    ["2", "parked"],
  );
});

test("what is said about a trigger is in the language of the editor", (t) => {
  useDutch(t);
  const groups = triggerGroups(triggerIds(source + "[motion, parked]")!);
  const [, , parked] = triggerOptions(
    [...groups.values()].flatMap(({ definitions }) => definitions),
    "",
  );
  assert.match(parked.detail, /Uitgeschakeld$/);
  assert.doesNotMatch(triggerCard(groups.get("parked")!).value!, /^Trigger ID/);
});
