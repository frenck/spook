import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { deviceCleanup } from "../../../src/editor/cleanup/devices.ts";

function review(text: string, kind: "automation" | "script" = "automation") {
  const doc = parseDocument(text, { stringKeys: true, logLevel: "silent" });
  assert.deepEqual(doc.errors, []);
  assert.ok(isMap(doc.contents));
  return deviceCleanup(doc.contents, kind);
}

test("device trigger reviews point to literal values in modern and legacy groups", () => {
  const text = `triggers:
  - trigger: device # private
    device_id: private_device
  - triggers:
      - platform: "device"
      - trigger: state
  - platform: device_tracker
actions:
  - wait_for_trigger: {trigger: 'device'}
`;
  const findings = review(text);
  assert.deepEqual(
    findings.map(({ start, end }) => text.slice(start, end)),
    ["device", '"device"', "'device'"],
  );
  assert.equal(review("trigger: {platform: device}").length, 1);
  for (const { message } of findings) {
    assert.match(message, /review/i);
    assert.match(message, /state or event/);
    assert.doesNotMatch(message, /deprecated|unsupported|private/i);
  }
});

test("script waits include nested action branches but exclude lookalike data", () => {
  const text = `fields:
  example:
    default: {wait_for_trigger: {trigger: device}}
sequence:
  - action: notify.send_message
    data: {wait_for_trigger: {trigger: device}}
  - variables: {triggers: [{platform: device}]}
  - choose:
      - conditions: [{condition: device}]
        sequence:
          - wait_for_trigger:
              - triggers:
                  - platform: device
`;
  const [issue, ...rest] = review(text, "script");
  assert.deepEqual(rest, []);
  assert.equal(issue.start, text.lastIndexOf("device"));
});

test("skip indirect, dynamic, ambiguous and blueprint trigger choices", () => {
  for (const text of [
    "trigger: {trigger: !input device}",
    "trigger: {trigger: '{{ device }}'}",
    "trigger: {trigger: device, platform: device}",
    "trigger: {trigger: device, <<: {platform: state}}",
    "trigger: {trigger: device}\ntriggers: []",
    "value: &name device\ntrigger: {trigger: *name}",
    "use_blueprint: {path: example.yaml}\ntrigger: {trigger: device}",
    "conditions: [{condition: device}]\nactions: [{device_id: device}]",
  ])
    assert.deepEqual(review(text), [], text);
});
