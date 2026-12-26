import assert from "node:assert/strict";
import test from "node:test";

import { render } from "../../../src/editor/drafts/draft.ts";
import {
  draftSteps,
  traceRanges,
} from "../../../src/editor/runs/trace-paths.ts";

function check(
  text: string,
  kind: "automation" | "script",
  expected: Record<string, string>,
) {
  const result = traceRanges(text, kind, Object.keys(expected));
  for (const [path, start] of Object.entries(expected)) {
    const span = result.get(path);
    assert.ok(span, path);
    assert.ok(
      text.slice(span.start, span.end).startsWith(start),
      path + " mapped to " + text.slice(span.start, span.end),
    );
    assert.equal(text[span.end - 1]?.trim().length, 1);
  }
}

test("recorded paths index grouped triggers, logical checks and entity results", () => {
  const text = render({
    triggers: [
      { trigger: "event", enabled: false },
      { triggers: [{ trigger: "time" }, { trigger: "state" }] },
    ],
    conditions: [
      { or: [{ condition: "state", entity_id: ["light.a", "light.b"] }] },
    ],
    actions: [{ action: "light.turn_on" }],
  });
  check(text, "automation", {
    "trigger/2": "- trigger: state",
    "condition/0": "- or:",
    "condition/0/conditions/0": "- condition: state",
    "condition/0/conditions/0/entity_id/1": "- light.b",
    "action/0": "- action: light.turn_on",
  });
});

test("an empty group of triggers does not count, like in Home Assistant", () => {
  const text =
    "triggers:\n  - triggers:\n  - triggers: []\n  - trigger: state\nactions: []\n";
  check(text, "automation", { "trigger/0": "- trigger: state" });
  assert.equal(traceRanges(text, "automation", ["trigger/1"]).size, 0);
});

test("legacy keys, singleton actions, conditions and nested if paths", () => {
  const text = render({
    trigger: { platform: "time" },
    condition: "{{ ready }}",
    action: {
      if: [{ condition: "state", entity_id: "light.hall" }],
      then: { delay: 4 },
      else: [{ stop: "done" }],
    },
  });
  check(text, "automation", {
    "trigger/0": "platform: time",
    "condition/0": '"{{ ready }}"',
    "action/0": "if:",
    "action/0/if/condition/0/entity_id/0": "light.hall",
    "action/0/then/0": "delay: 4",
    "action/0/else/0": "- stop: done",
  });
});

test("script paths cover choices, loops and explicit and implicit parallel sequences", () => {
  const text = render({
    sequence: [
      {
        choose: [
          {
            conditions: "{{ ready }}",
            sequence: [
              {
                repeat: {
                  while: [{ condition: "time" }],
                  sequence: [{ delay: 1 }],
                },
              },
            ],
          },
        ],
        default: [
          { parallel: [{ delay: 3 }, { sequence: [{ stop: "Done" }] }] },
        ],
      },
    ],
  });
  check(text, "script", {
    "sequence/0/choose/0": "- conditions:",
    "sequence/0/choose/0/conditions/0": '"{{ ready }}"',
    "sequence/0/choose/0/sequence/0/repeat/while/0": "- condition: time",
    "sequence/0/choose/0/sequence/0/repeat/sequence/0": "- delay: 1",
    "sequence/0/default/0/parallel/0/sequence/0": "- delay: 3",
    "sequence/0/default/0/parallel/1/sequence/0": "- stop: Done",
  });
});

test("never guess missing steps, manual triggers, action data or conflicting sections", () => {
  const text = render({
    triggers: [{ trigger: "time" }],
    actions: [{ action: "test.run", data: { sequence: [{ stop: "Done" }] } }],
  });
  assert.equal(
    traceRanges(text, "automation", [
      "trigger",
      "trigger/1",
      "action/0/data/sequence/0",
      "action/0/sequence/0",
      "action/00",
      "action/0/",
      "sequence/0",
    ]).size,
    0,
  );
  for (const extra of [
    "action: {delay: 2}",
    "actions: []",
    "use_blueprint: {}",
    "invalid: [",
  ])
    assert.equal(traceRanges(text + extra, "automation", ["action/0"]).size, 0);
});

test("locate a recorded entity in a reformatted draft with unrelated edits", () => {
  const recorded = render({
    conditions: [
      { condition: "numeric_state", entity_id: "sensor.lux", below: 20 },
    ],
    actions: [{ delay: 1 }],
  });
  const draft = [
    "alias: New name",
    "conditions:",
    "  - condition: numeric_state # guard",
    "    entity_id: 'sensor.lux'",
    "    below: 20",
    "actions: [{delay: 2}]",
  ].join("\n");
  const path = "condition/0/entity_id/0";
  const span = draftSteps(recorded, draft, "automation", [path]).get(path);
  assert.ok(span);
  assert.equal(draft.slice(span.start, span.end), "'sensor.lux'");
  assert.equal(
    draftSteps(recorded, draft.replace("20", "30"), "automation", [path]).get(
      path,
    ),
    undefined,
  );
});

test("reject a matching nested action when its branch changed", () => {
  const recorded = "sequence: [{if: '{{ ready }}', then: [{delay: 5}]}]";
  const path = "sequence/0/then/0";
  assert.ok(draftSteps(recorded, recorded, "script", [path]).get(path));
  assert.equal(
    draftSteps(recorded, recorded.replace("ready", "away"), "script", [
      path,
    ]).get(path),
    undefined,
  );
});

test("never relocate a shifted, repeated, missing or unsafe step", () => {
  const recorded = "sequence: [{delay: 1}]";
  const duplicate = "sequence: [{delay: 1}, {delay: 1}]";
  for (const draft of [
    duplicate,
    "sequence: [{delay: 2}, {delay: 1}]",
    "sequence: []",
    "sequence: [",
    "sequence: [{delay: '1'}]",
    "sequence: [{delay: 1, delay: 1}]",
    "alias: &a 1\nsequence: [{delay: *a}]",
    "sequence: [{delay: .inf}]",
    "sequence: [{delay: 1}]\nuse_blueprint: {}",
  ])
    assert.equal(
      draftSteps(recorded, draft, "script", ["sequence/0"]).get("sequence/0"),
      undefined,
      draft,
    );
  assert.equal(
    draftSteps(duplicate, recorded, "script", ["sequence/0"]).get("sequence/0"),
    undefined,
  );
  assert.equal(
    draftSteps(recorded, recorded, "script", ["sequence/0/unknown"]).get(
      "sequence/0/unknown",
    ),
    undefined,
  );
});
