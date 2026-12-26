import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { actionSteps } from "../../../src/editor/automations/automation-rows.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";
import { responseIssue } from "../../../src/editor/validation/response-issues.ts";

const services = {
  weather: { get_forecasts: { response: { optional: false } } },
  light: { turn_on: {} },
  script: { turn_on: {}, morning: { response: { optional: true } } },
  custom: { broken: { response: {} } },
};

function issues(text: string) {
  return sections(text, undefined).flatMap(({ text, start }) => {
    const root = parseDocument(text, { logLevel: "error" }).contents;
    assert.ok(isMap(root));
    return [...actionSteps(root)].flatMap(
      (step) => responseIssue(step, services, start) ?? [],
    );
  });
}

test("highlight the call for missing responses and the key for unsupported ones", () => {
  const text = `automation:
  - actions:
      - repeat:
          sequence:
            - service: weather.get_forecasts
              data: {response_variable: misplaced}
script:
  evening:
    sequence:
      - action: light.turn_on
        'response_variable': result`;
  assert.deepEqual(
    issues(text).map(({ start, end, code }) => [text.slice(start, end), code]),
    [
      ["weather.get_forecasts", "action.response_required"],
      ["'response_variable'", "action.response_unsupported"],
    ],
  );
});

test("only direct script calls can capture the result", () => {
  const result = issues(`automation:
  - actions:
      - action: script.morning
      - action: script.morning
        response_variable: result
      - action: script.turn_on
        target: {entity_id: script.morning}
        response_variable: result`);
  assert.equal(result.length, 1);
  assert.match(result[0].message, /Call the script directly/);
});

test("ignore valid calls, missing metadata, templates and ambiguous steps", () => {
  assert.deepEqual(
    issues(`automation:
  - actions:
      - action: weather.get_forecasts
        response_variable: forecast
      - action: light.turn_on
      - action: script.unregistered
        response_variable: result
      - action: custom.broken
        response_variable: result
      - action: "{{ chosen }}"
        response_variable: result
      - action: !input weather.get_forecasts
      - action: weather.get_forecasts
        service: light.turn_on
      - action: light.turn_on
        data:
          action: weather.get_forecasts
          response_variable: local`),
    [],
  );
});
