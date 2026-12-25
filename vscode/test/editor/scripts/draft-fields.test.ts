import assert from "node:assert/strict";
import test from "node:test";

import { scriptDraftFields } from "../../../src/editor/scripts/draft-fields.ts";

test("expose only script call metadata and literal selector choices", () => {
  const fields = scriptDraftFields(`alias: Hall
fields:
  speed:
    name: Speed
    description: Choose the fan speed
    required: true
    advanced: false
    default: "{{ secret }}"
    example: private
    selector:
      select:
        options:
          - {value: slow, label: Slow}
          - {value: fast, label: Fast}
  quiet:
    selector:
      boolean:
variables: {secret: hidden}
sequence:
  - stop: "{{ secret }}"`);
  assert.deepEqual(fields, {
    speed: {
      name: "Speed",
      description: "Choose the fan speed",
      required: true,
      selector: {
        select: {
          options: [
            { value: "slow", label: "Slow" },
            { value: "fast", label: "Fast" },
          ],
        },
      },
    },
    quiet: { required: false, selector: { boolean: {} } },
  });
});

test("an empty or removed fields map masks all saved fields", () => {
  assert.deepEqual(scriptDraftFields("sequence: []"), {});
  assert.deepEqual(scriptDraftFields("sequence: {stop: Done}\nfields: {}"), {});
});

test("reject ambiguous documents instead of returning partial metadata", () => {
  for (const text of [
    "fields: {}",
    "sequence: [",
    "sequence: []\nid: other",
    "sequence: []\nuse_blueprint: {}",
    "sequence: []\n<<: {fields: {secret: {}}}",
    ...[
      "null",
      "[]",
      "{x: null}",
      "{x: {}, x: {}}",
      "{a: &a {}, b: *a}",
      "{__proto__: {}}",
      "{x: {required: '{{ secret }}'}}",
      "{x: {name: !secret name}}",
      "{x: {description: '{{ secret }}'}}",
      "{x: {selector: {text: {}, number: {}}}}",
      '{x: {selector: {select: {options: ["{{ secret }}"]}}}}',
      "{x: {selector: {object: {fields: {inner: {default: private}}}}}}",
      "{good: {}, bad: {reqired: true}}",
    ].map((fields) => "sequence: []\nfields: " + fields),
  ])
    assert.equal(scriptDraftFields(text), undefined, text);
});

test("mixed-case declarations keep distinct identifiers without exposing inherited keys", () => {
  assert.deepEqual(
    scriptDraftFields(
      "sequence: []\nfields: {roomName: {required: true}, roomname: {}}",
    ),
    { roomName: { required: true }, roomname: { required: false } },
  );
  assert.equal(
    scriptDraftFields("sequence: []\nfields: {toString: {}}"),
    undefined,
  );
});
