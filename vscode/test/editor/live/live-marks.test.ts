import assert from "node:assert/strict";
import test from "node:test";

import type { Indicator } from "../../../src/editor/live/live-draft.ts";
import {
  liveFeedback,
  type LiveMarkOptions,
  liveMarks,
} from "../../../src/editor/live/live-marks.ts";

const options: LiveMarkOptions = {
  feedback: "all",
  local: false,
  reduceMotion: "off",
  highContrast: false,
};

const listening: Indicator = {
  kind: "trigger",
  line: 1,
  endLine: 2,
  tone: "quiet",
  pending: true,
  text: "Listening",
  description: "Trigger listening for changes",
};
const fired: Indicator = {
  kind: "trigger",
  line: 4,
  endLine: 5,
  tone: "flash",
  text: "Triggered at 10:00",
  description: "Trigger fired at 10:00",
};
const passes: Indicator = {
  kind: "condition",
  line: 7,
  endLine: 9,
  tone: "pass",
  text: "Condition passes",
  description: "Condition passes",
};
const template: Indicator = {
  kind: "template",
  line: 12,
  endLine: 12,
  templateRange: [200, 228],
  tone: "quiet",
  text: "on",
  description: "Template result: on",
};

test("every line mark carries a text equivalent, icons included", () => {
  const { lines, templates } = liveMarks([listening, fired, passes, template], {
    ...options,
    local: true,
  });
  assert.deepEqual(
    lines.map(({ description }) => description),
    [
      "Draft · Trigger listening for changes",
      "Draft · Trigger fired at 10:00",
      "Draft · Condition passes",
    ],
  );
  assert.equal(lines[2].icon, "pass");
  assert.equal(lines[2].label, undefined);
  assert.deepEqual(templates, [
    { start: 200, end: 228, value: "on", earlier: undefined },
  ]);
});

test("high contrast spells out pass and fail next to the icon", () => {
  const { lines } = liveMarks([passes], { ...options, highContrast: true });
  assert.equal(lines[0].icon, "pass");
  assert.equal(lines[0].label, "Condition passes");
});

test("reduced motion keeps the trigger reading but drops the flash", () => {
  const [moving] = liveMarks([fired], options).lines;
  assert.equal(moving.highlight, true);
  for (const reduceMotion of ["auto", "on", undefined] as const) {
    const [still] = liveMarks([fired], { ...options, reduceMotion }).lines;
    assert.equal(still.highlight, false);
    assert.equal(still.label, "Triggered at 10:00");
  }
});

test("results keep pending marks for the hover and off hides everything", () => {
  const all = [listening, fired, passes, template];
  const results = liveMarks(all, { ...options, feedback: "results" });
  assert.deepEqual(
    results.lines.map(({ line, label, description }) => [
      line,
      label,
      description,
    ]),
    [
      [1, undefined, "Trigger listening for changes"],
      [4, "Triggered at 10:00", "Trigger fired at 10:00"],
      [7, undefined, "Condition passes"],
    ],
  );
  assert.equal(results.templates.length, 1);
  const waiting = { ...template, pending: true, text: "Waiting…" };
  assert.deepEqual(
    liveMarks([waiting], { ...options, feedback: "results" }).templates,
    [],
  );
  assert.equal(liveMarks([waiting], options).templates.length, 1);
  assert.deepEqual(liveMarks(all, { ...options, feedback: "off" }), {
    lines: [],
    templates: [],
  });
});

test("an unknown feedback setting falls back to results", () => {
  assert.equal(liveFeedback("all"), "all");
  assert.equal(liveFeedback("off"), "off");
  assert.equal(liveFeedback("loud"), "results");
  assert.equal(liveFeedback(undefined), "results");
});

test("marks from before a lost connection say when they were true", () => {
  const asOf = new Date();
  asOf.setHours(14, 5);
  const failed: Indicator = { ...passes, tone: "fail" };
  const { lines, templates } = liveMarks(
    [passes, failed, listening, fired, template].map((indicator) => ({
      ...indicator,
      asOf,
    })),
    { ...options, highContrast: true },
  );
  const time = lines[0].earlier!;
  assert.match(time, /5/);
  assert.deepEqual(
    lines.map(({ icon, label, description }) => [icon, label, description]),
    [
      ["pass", `Condition passed at ${time}`, `Condition passed at ${time}`],
      [
        "fail",
        `Condition did not pass at ${time}`,
        `Condition did not pass at ${time}`,
      ],
      [undefined, undefined, "Not listening now"],
      [undefined, "Triggered at 10:00", "Trigger fired at 10:00"],
    ],
  );
  assert.deepEqual(templates, [
    { start: 200, end: 228, value: "on", earlier: time },
  ]);
});

test("a mark from another day has its date", () => {
  const today = new Date();
  const [recent] = liveMarks([{ ...passes, asOf: today }], options).lines;
  const old = new Date(2020, 0, 2, 14, 5);
  const [aged] = liveMarks([{ ...passes, asOf: old }], options).lines;
  assert.doesNotMatch(recent.earlier!, new RegExp(`${today.getFullYear()}`));
  assert.match(aged.earlier!, /2020/);
});

test("a practice mark says practice, also while the text has edits", () => {
  const { lines } = liveMarks([passes], {
    ...options,
    practice: true,
    local: true,
    file: true,
  });
  assert.equal(lines[0].description, "Practice · Condition passes");
});
