import assert from "node:assert/strict";
import test from "node:test";

import { mayCallScript } from "../../../src/editor/scripts/callers.ts";
import { fakeDocument } from "../../document.ts";

const script = { key: "hall", ref: { id: "script.renamed" } };

function calls(step: string) {
  return mayCallScript(fakeDocument("sequence:\n  - " + step), script);
}

test("script callers respect action keys and renamed targets", () => {
  assert.ok(calls("action: script.hall"));
  assert.ok(
    calls("service: script.turn_on\n    target: {entity_id: script.renamed}"),
  );
  assert.ok(!calls("action: script.hallway # script.hall"));
  assert.ok(
    !calls("action: script.turn_on\n    target: {entity_id: script.other}"),
  );
  assert.ok(!calls("action: script.other"));
});

test("ambiguous targets stay eligible for a refresh", () => {
  assert.ok(calls("action: script.turn_on\n    target: {area_id: kitchen}"));
  assert.ok(
    calls(
      "action: script.turn_on\n    target: {entity_id: [script.a, script.b]}",
    ),
  );
  assert.ok(calls("action: script.hall\n    data: ["));
});

test("a caller edit invalidates its references", () => {
  let text = "sequence: [{action: script.hall}]";
  const doc = fakeDocument(() => text);
  assert.ok(mayCallScript(doc, script));
  text = "sequence: [{action: script.hallway}]";
  doc.version++;
  assert.ok(!mayCallScript(doc, script));
});
