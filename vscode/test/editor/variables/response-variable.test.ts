import assert from "node:assert/strict";
import test from "node:test";

import { responsePosition } from "../../../src/editor/variables/response-variable.ts";

test("complete existing response names at a stop, never at the declaration", () => {
  const text = `sequence:
  - action: weather.get_forecasts
    response_variable: forecast
  - stop: Done
    response_variable: 'fo'
  - variables: {later: 1}`;
  const span = responsePosition(text, text.indexOf("'fo'") + 3, "script")!;
  assert.equal(text.slice(span.start, span.end), "fo");
  assert.deepEqual(
    span.variables.map((v) => v.name),
    ["forecast"],
  );
  assert.equal(
    responsePosition(text, text.indexOf("forecast\n"), "script"),
    undefined,
  );
  assert.equal(
    responsePosition(text, text.indexOf("'fo'") + 3, "dashboard"),
    undefined,
  );
});
test("complete empty nested returns in scope, skip unrelated action data", () => {
  const text = `variables: {result: {}}
actions:
  - if: []
    then:
      - stop: Done
        response_variable: `;
  assert.deepEqual(
    responsePosition(text, text.length, "automation")?.variables.map(
      (v) => v.name,
    ),
    ["result"],
  );
  const data = text
    .replace("- stop: Done", "- action: script.run\n        data:")
    .replace("        response_variable", "          response_variable");
  assert.equal(responsePosition(data, data.length, "automation"), undefined);
});
