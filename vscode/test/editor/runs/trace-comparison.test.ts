import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { render } from "../../../src/editor/drafts/draft.ts";
import { comparisonText } from "../../../src/editor/runs/trace-comparison.ts";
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
  # Passed · Value 12
  # Not passed · Value 19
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
    /  # sequence\/0 · Then branch\n  # sequence\/0\/if · Passed\n  - if: \|-/,
  );
  assert.match(result, /      # Recorded\n      - delay: 1/);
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
# sequence/4 · Failed · bad --- key: value
# sequence/5 · Disabled
`),
  );
});

test("keep document markers and CRLF when no steps were recorded", () => {
  const text = "---\r\nsequence: []\r\n...";
  assert.equal(compare(text, []), text + "\r\n# No steps recorded\r\n");
});
