import assert from "node:assert/strict";
import test from "node:test";
import {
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
