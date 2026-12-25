import assert from "node:assert/strict";
import test from "node:test";

import {
  automationScenario,
  behaviorDiff,
} from "../../../src/editor/copilot/behavior.ts";

const yaml = `id: private_entry
alias: Private window
mode: restart
triggers:
  - trigger: state
    entity_id: binary_sensor.private
    to: "on"
    for: "00:10:00"
conditions:
  - condition: numeric_state
    entity_id: sensor.private
    above: 314159
actions:
  - action: light.turn_on
    target: {entity_id: light.private}
  - delay: {minutes: 2}
  - action: light.turn_off
    target: {entity_id: light.private}
`;
const list = (s: string) => "- " + s.trimEnd().replaceAll("\n", "\n  ") + "\n";
const reviewed = (before: string, after: string, offset = 0) => {
  const result = behaviorDiff(before, after, offset);
  assert.equal(result.status, "ok");
  assert.doesNotMatch(
    JSON.stringify(result),
    /private|314159|light\.|sensor\./i,
  );
  return result.changes;
};
test("compare count-preserving edits without returning private identifiers or values", () => {
  assert.deepEqual(
    reviewed(
      yaml,
      yaml
        .replace("Private window", "Alias")
        .replace("mode: restart", "mode: restart # untouched"),
    ),
    [],
  );
  const changes = reviewed(
    yaml,
    yaml
      .replace("restart", "parallel")
      .replace("00:10", "00:12")
      .replace("314159", "314160")
      .replace("light.private", "light.other"),
  );
  assert.deepEqual(
    changes.map((c) => c.kind),
    [
      "mode",
      "triggers",
      "conditions",
      "actions",
      "timing",
      "thresholds",
      "targets",
    ],
  );
  assert.deepEqual(changes[0], {
    kind: "mode",
    before: "restart",
    after: "parallel",
  });
  assert.deepEqual(
    changes.find((c) => c.kind === "timing"),
    { kind: "timing", before: 2, after: 2 },
  );
});
test("match one stable ID across list reordering and package boundaries", () => {
  const a = list(yaml),
    b = list(yaml.replace("private_entry", "private_second"));
  const changed = b.replace("restart", "single");
  assert.deepEqual(reviewed(a + b, changed + a, a.length), [
    { kind: "mode", before: "restart", after: "single" },
  ]);
  assert.equal(behaviorDiff(a + b, a + a, a.length).status, "unavailable");
  assert.equal(behaviorDiff(a + a, a + b, 0).status, "unavailable");
  const packageText =
    "automation:\n  " + a.trimEnd().replaceAll("\n", "\n  ") + "\n";
  assert.deepEqual(
    reviewed(
      packageText,
      packageText.replace("restart", "queued"),
      packageText.indexOf("mode"),
    ),
    [{ kind: "mode", before: "restart", after: "queued" }],
  );
});
test("legacy keys, unknown modes, removed IDs and nested wait timing", () => {
  const legacy = yaml
    .replace("triggers:", "trigger:")
    .replace("actions:", "action:")
    .replace("conditions:", "condition:")
    .replace("- trigger:", "- platform:");
  const after =
    legacy
      .replace("id: private_entry\n", "")
      .replace("restart", "private_mode") +
    "  - choose:\n      - conditions: []\n        sequence:\n          - wait_template: '{{ private }}'\n            timeout: 12\n";
  assert.deepEqual(reviewed(legacy, after), [
    { kind: "id", before: "present", after: "absent" },
    { kind: "mode", before: "restart", after: "unknown" },
    { kind: "actions", before: 3, after: 4 },
    { kind: "timing", before: 2, after: 3 },
  ]);
});
test("refuse ambiguous, malformed, indirect and out-of-scope YAML", () => {
  for (const s of [
    "",
    "sequence: []",
    "actions: [",
    yaml.replace("state", "!secret private"),
    yaml.replace("state", "&state state"),
    yaml.replace("state", "*value"),
    yaml + "action: []\n",
    yaml + "use_blueprint: {}\n",
    "x".repeat(1_000_001),
  ]) {
    assert.equal(behaviorDiff(s, yaml).status, "unavailable");
    assert.equal(
      automationScenario(s, 0, { event: "restart" }).status,
      "unavailable",
    );
  }
  assert.equal(
    automationScenario(yaml, 0, { event: "reload" }, "script").status,
    "unavailable",
  );
});
function scenario(text: string, event: string, elapsedSeconds?: number) {
  const result = automationScenario(text, 0, { event, elapsedSeconds });
  assert.equal(result.status, "ok");
  assert.doesNotMatch(
    JSON.stringify(result),
    /private|314159|light\.|sensor\./i,
  );
  return result;
}
test("restart or reload cancels a hold, interrupts actions or happens after completion", () => {
  for (const event of ["restart", "reload"]) {
    const pending = scenario(yaml, event);
    assert.equal(pending.phase, "trigger hold");
    assert.equal(pending.remainingSeconds, 300);
    assert.match(pending.outcome, /cancels/);
    const running = scenario(yaml, event, 670);
    assert.equal(running.phase, "delay");
    assert.equal(running.step, 2);
    assert.equal(running.remainingSeconds, 50);
    assert.equal(running.laterActions, 1);
    assert.deepEqual(running.delays, [{ step: 2, from: 600, until: 720 }]);
    assert.equal(scenario(yaml, event, 730).phase, "complete");
  }
});
test("retrigger starts at trigger firing, with independent concurrency outcomes", () => {
  for (const mode of ["single", "restart", "queued", "parallel"]) {
    const active = scenario(yaml.replace("restart", mode), "retrigger", 20);
    assert.equal(active.phase, "delay");
    assert.equal(
      active.firstRun,
      mode === "restart" ? "interrupted" : "continues",
    );
    const start = mode === "queued" ? 120 : 20;
    assert.deepEqual(
      active.secondRunIfAdmitted,
      mode === "single"
        ? undefined
        : { startSeconds: start, finishSeconds: start + 120 },
    );
  }
});
test("do not invent times beyond templates, disabled steps, or branches", () => {
  for (const step of [
    "delay: '{{ private }}'",
    "choose: []",
    "delay: 10\n    enabled: false",
    "action: '{{ private }}'",
  ]) {
    const result = scenario(
      yaml.replace("delay: {minutes: 2}", step),
      "retrigger",
      300,
    );
    assert.equal(result.phase, "unknown");
    assert.equal(result.unsupportedStep, 2);
  }
  const many = scenario(yaml + "  - delay: 1\n".repeat(10), "retrigger", 129);
  assert.equal(many.delays.length, 8);
  assert.equal(many.moreDelays, true);
});
test("reject unsupported inputs and dynamic or ambiguous trigger holds", () => {
  for (const input of [
    {},
    null,
    { event: "run" },
    { event: "restart", more: true },
    ...[-1, 604801, "1", NaN, 0.5].map((elapsedSeconds) => ({
      event: "reload",
      elapsedSeconds,
    })),
  ])
    assert.equal(automationScenario(yaml, 0, input).status, "unavailable");
  for (const s of [
    yaml.replace('"00:10:00"', "'{{ private }}'"),
    yaml.replace("conditions:", "  - trigger: sun\nconditions:"),
    yaml + "  - delay: 1\n".repeat(101),
  ])
    assert.equal(
      automationScenario(s, 0, { event: "restart" }).status,
      "unavailable",
    );
});

test("deep flow collections and recursive aliases cannot escape analysis", () => {
  for (const data of [
    "&loop [*loop]",
    "[".repeat(70) + "1" + "]".repeat(70),
    "[".repeat(3000) + "1" + "]".repeat(3000),
    "[broken",
  ]) {
    const text = yaml + "variables:\n  sample: " + data + "\n";
    assert.equal(
      automationScenario(text, 0, { event: "restart" }).status,
      "unavailable",
    );
    assert.equal(behaviorDiff(text, yaml).status, "unavailable");
    assert.equal(behaviorDiff(yaml, text).status, "unavailable");
  }
});

test("non-automation drafts and unsupported modes never produce simulated outcomes", () => {
  for (const kind of ["script", "dashboard", "scene", "fragment"]) {
    assert.equal(behaviorDiff(yaml, yaml, 0, kind).status, "unavailable");
    assert.equal(
      automationScenario(yaml, 0, { event: "restart" }, kind).status,
      "unavailable",
    );
  }
  for (const doc of [
    yaml.replace("restart", "unknown"),
    yaml.replace("- trigger: state", "- trigger: state\n    enabled: false"),
  ]) {
    assert.equal(
      automationScenario(doc, 0, { event: "retrigger" }).status,
      "unavailable",
    );
  }
});

test("a note changes nothing an automation does", () => {
  const noted = yaml
    .replace("    above:", "    note: Dark\n    above:")
    .replace("  - delay:", "  - note: Wait\n    delay:");
  assert.deepEqual(reviewed(yaml, noted), []);

  const message = (text: string) =>
    yaml.replace("target: {entity_id: light.private}", `data: {note: ${text}}`);
  assert.notDeepEqual(reviewed(message("One"), message("Two")), []);
});
