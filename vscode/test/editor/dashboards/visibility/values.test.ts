import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { valueProblems } from "../../../../src/editor/dashboards/visibility/values.ts";

function check(text: string) {
  const doc = parseDocument(text, { logLevel: "error" });
  assert.deepEqual(doc.errors, []);
  assert.ok(isMap(doc.contents));
  return valueProblems(doc.contents, text).map((problem) => {
    assert.equal(problem.code, "dashboard.visibility.option");
    assert.ok(problem.message.trim());
    return [text.slice(problem.start, problem.end), problem.replacement];
  });
}

test("weekday corrections span individual names without touching quotes or comments", () => {
  assert.deepEqual(
    check(
      "# 👻\r\ncondition: time\r\nweekdays: [mon, 'tue', \"wde\", fri, someday] # keep",
    ),
    [
      ["wde", "wed"],
      ["someday", undefined],
    ],
  );
  assert.deepEqual(check("condition: time\nweekdays:\n  - 'MON'\n  - sat"), [
    ["MON", "mon"],
  ]);
});

test("never suggest a duplicate weekday or guess around dynamic siblings", () => {
  for (const other of ["wed", "!secret day", "'{{ day }}'", "*shared"])
    assert.deepEqual(check("condition: time\nweekdays: [wde, " + other + "]"), [
      ["wde", undefined],
    ]);
});

test("check literal location match modes unless the legacy locations field is present", () => {
  assert.deepEqual(check("condition: location\nmatch_mode: 'activ_zone'"), [
    ["activ_zone", "active_zone"],
  ]);
  assert.deepEqual(check("condition: location\nmatch_mode: any-zOne"), [
    ["any-zOne", "any_zone"],
  ]);
  for (const text of [
    "condition: location\nmatch_mode: active_zone",
    "condition: location\nlocations: [home]\nmatch_mode: any_zoen",
    "condition: location\nmatch_mode: !secret mode",
    "condition: location\nmatch_mode: &shared any_zoen",
    "condition: location\nmatch_mode: '{{ mode }}'",
    "condition: location\nmatch_mode: [other]",
    "condition: time\nweekdays: mn",
    "condition: time\nweekdays: &shared [mn]",
    "condition: time\nweekdays: [!secret mn, &shared wde, *shared, '{{ day }}', \"m\\u006e\"]",
    "condition: state\nweekdays: [mn]",
    "condition: !secret time\nweekdays: [mn]",
    "condition: time\n<<: *defaults\nweekdays: [mn]",
  ])
    assert.deepEqual(check(text), [], text);
});
