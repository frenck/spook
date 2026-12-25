import assert from "node:assert/strict";
import test from "node:test";

import { sectionProblems } from "../../../src/editor/configuration/section-problems.ts";
import { fakeDocument } from "../../document.ts";

test("reuse local checks across sibling edits but respect domain and version changes", () => {
  let text = `morning:
  fields:
    temperature:
      selector: {number: {mode: slidre}}
  sequence:
    - delay: {minute: 1}
    - action: weather.get_forecasts
      response_variable: ""
`.replaceAll("\n", "\r\n");
  const doc = fakeDocument(() => text);
  const initial = sectionProblems(doc, "script");
  assert.deepEqual(
    initial.map(({ start, end, warning }) => [
      text.slice(start, end),
      !!warning,
    ]),
    [
      ["slidre", false],
      ["minute", false],
      ['""', true],
    ],
  );
  assert.equal(sectionProblems(doc, "script"), initial);
  assert.deepEqual(sectionProblems(doc, "template"), []);
  assert.deepEqual(sectionProblems(doc, "script"), initial);
  text = "morning: {sequence: [{delay: {minutes: 1}}]}";
  doc.version++;
  assert.deepEqual(sectionProblems(doc, "script"), []);
});
