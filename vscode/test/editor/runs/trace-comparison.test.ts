import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { render } from "../../../src/editor/drafts/draft.ts";
import {
  comparisonPair,
  comparisonText,
} from "../../../src/editor/runs/trace-comparison.ts";
import type { Step } from "../../../src/editor/runs/trace-data.ts";
import { traceRanges } from "../../../src/editor/runs/trace-paths.ts";

function step(path: string, outcome: string, detail?: string): Step {
  return { path, outcome, detail, time: 123, failed: false };
}

function compare(text: string, steps: Step[]) {
  const ranges = traceRanges(
    text,
    "script",
    steps.map(({ path }) => path),
  );
  const result = comparisonText(text, steps, ranges);
  assert.deepEqual(parse(result), parse(text));
  return result;
}

test("place visits in source order and preserve repeated outcomes without timing noise", () => {
  const text = render({ sequence: [{ delay: 1 }, { stop: "Done" }] });
  const steps = [
    step("sequence/1", "Recorded"),
    step("sequence/0", "Passed", "Value 12"),
    step("sequence/0", "Not passed", "Value 19"),
  ];
  const result = compare(text, steps);
  assert.equal(
    result,
    `sequence:
  # Passed
  # Not passed
  - delay: 1
  # Recorded
  - stop: Done
`,
  );
  assert.equal(
    compare(
      text,
      steps.map((s) => ({ ...s, time: 456 })),
    ),
    result,
  );
});

test("disambiguate paths sharing a line without splitting multiline templates", () => {
  const text = render({
    sequence: [{ if: "{{ ready\n   and home }}", then: [{ delay: 1 }] }],
  });
  const result = compare(text, [
    step("sequence/0", "Then branch"),
    step("sequence/0/if", "Passed"),
    step("sequence/0/then/0", "Recorded"),
  ]);
  assert.match(
    result,
    / {2}# sequence\/0 · Then branch\n {2}# sequence\/0\/if · Passed\n {2}- if: \|-/,
  );
  assert.match(result, / {6}# Recorded\n {6}- delay: 1/);
});

test("append unmatched steps safely after a keep-chomp block scalar", () => {
  const text = render({ sequence: [{ stop: "Done\n\n" }] });
  const result = compare(text, [
    step("sequence/0", "Recorded"),
    step("sequence/4", "Failed", "bad\r\n---\nkey: value"),
    step("sequence/5", "Disabled"),
  ]);
  assert.ok(
    result.endsWith(`# Steps without a matching line
# sequence/4 · Failed
# sequence/5 · Disabled
`),
  );
});

test("keep document markers and CRLF when no steps were recorded", () => {
  const text = "---\r\nsequence: []\r\n...";
  assert.equal(compare(text, []), text + "\r\n# No steps recorded\r\n");
});

function side(steps: Step[], text = "sequence:\n  - delay: 1\n  - delay: 2\n") {
  return {
    text,
    steps,
    run: {
      id: "run",
      start: 0,
      outcome: "Finished",
      failed: false,
      trigger: "time pattern",
    },
    ranges: traceRanges(
      text,
      "script",
      steps.map((s) => s.path),
    ),
    labels: new Map([
      ["sequence/0", "Check light"],
      ["sequence/1", "Wait"],
    ]),
  };
}

test("summarize the first differing decision and measured input by visit, independently", () => {
  const older = side([
    step("sequence/0", "Passed", "Value 7"),
    step("sequence/0", "Passed", "Value 6"),
    step("sequence/1", "Then branch"),
  ]);
  const newer = side([
    step("sequence/0", "Passed", "Value 8"),
    step("sequence/0", "Not passed", "Value 2"),
    step("sequence/1", "Else branch"),
  ]);
  const [left, right] = comparisonPair(older, newer);
  assert.doesNotMatch(left + right, /Value \d/);
  assert.match(left, /Finished · 3 recorded visits · time pattern/);
  assert.match(
    left,
    /First differing decision · Check light · sequence\/0 · visit 2 · Passed/,
  );
  assert.match(
    right,
    /First differing input · Check light · sequence\/0 · visit 1 · Passed/,
  );
  assert.match(right, /# → Not passed/);
  assert.equal(right.match(/# →/g)?.length, 1);
  assert.deepEqual(parse(left), parse(older.text));
  assert.deepEqual(parse(right), parse(newer.text));
});

test("reordered parallel visits and clock changes alone do not mark a decision", () => {
  const steps = [
    step("sequence/0", "Passed"),
    step("sequence/1", "Not passed"),
  ];
  const [left, right] = comparisonPair(
    side(steps),
    side([...steps].reverse().map((s) => ({ ...s, time: 500 }))),
  );
  assert.equal(left, right);
  assert.doesNotMatch(left, /differing|Unmatched|→/);
});

test("unmatched visits are not verdicts, including when recorded YAML changed", () => {
  const [left, right] = comparisonPair(
    side([], "sequence: []\r\n"),
    side([step("sequence/0", "Passed")]),
  );
  assert.match(left, /Recorded YAML differs/);
  assert.match(left, /Unmatched visit · .*No recorded visit/);
  assert.doesNotMatch(left, /differing decision|(?<!\r)\n/);
  assert.match(right, /# → Passed/);
});

test("a missing measurement is explicit and errors and sensitive labels never enter added comments", () => {
  const older = side([
    step("sequence/0", "Passed", "Value 2 · expected above 1"),
  ]);
  const newer = side([step("sequence/0", "Failed", "raw API error")]);
  newer.labels.set("sequence/0", "Check\npassword: hunter2");
  const [left, right] = comparisonPair(older, newer);
  assert.equal(left.match(/First differing/g)?.length, 1);
  assert.match(right, /Failed · Input not recorded/);
  assert.doesNotMatch(right, /raw API error|hunter2/);
  assert.deepEqual(parse(right), parse(newer.text));
});

test("compare wait states by visit without treating time remaining as an input", () => {
  const wait = (detail: string) => step("sequence/1", "Recorded", detail);
  const older = side([
    wait("Wait completed · <1 ms remaining"),
    wait("Waiting when recorded · 1 h 2 min 3 s remaining"),
  ]);
  const newer = side([
    wait("Wait completed · 1.52 s remaining"),
    wait("Wait completed"),
  ]);
  const [left, right] = comparisonPair(older, newer);
  assert.match(
    left,
    /First differing decision · Wait · sequence\/1 · visit 2 · Waiting when recorded/,
  );
  assert.match(right, /# → Wait completed/);
  assert.doesNotMatch(
    left + right,
    /remaining|differing input|Input not recorded/,
  );
  assert.deepEqual(parse(left), parse(older.text));
});

test("omit unknown or failed wait details and distinguish timeout from completion", () => {
  const [left, right] = comparisonPair(
    side([step("sequence/1", "Timed out", "Wait timed out")]),
    side([step("sequence/1", "Recorded", "Wait completed · 0 ms remaining")]),
  );
  assert.match(left, /# → Wait timed out/);
  assert.match(right, /# → Wait completed/);
  const result = compare("sequence: [{delay: 1}]", [
    step("sequence/0", "Recorded", "Wait completed · private remaining"),
    { ...step("sequence/0", "Failed", "Wait completed"), failed: true },
  ]);
  assert.doesNotMatch(result, /Wait completed|private/);
});

test("script field changes are visible even when both runs took the same steps", () => {
  const same = side([step("sequence/0", "Recorded")]);
  const inputs = (level: number) => ({
    ...same,
    inputs: new Map([
      ["field.dim_level", level],
      ["field.secret_code", level + 2000],
    ]),
  });
  const [older, newer] = comparisonPair(inputs(37), inputs(82));
  assert.match(older, /# Recorded field · dim_level · 37/);
  assert.match(newer, /# Recorded field · dim_level · 82/);
  assert.doesNotMatch(
    older + newer,
    /secret_code|2037|2082|differing decision/,
  );
  assert.deepEqual(parse(older), parse(newer));
});

test("different hidden numbers still produce a visible difference", () => {
  const [a, b] = comparisonPair(
    side([step("sequence/0", "Passed", "Value 2389")]),
    side([step("sequence/0", "Passed", "Value 4923")]),
  );
  assert.notEqual(a, b);
  assert.match(a, /First differing input/);
  assert.doesNotMatch(a + b, /2389|4923/);
});
