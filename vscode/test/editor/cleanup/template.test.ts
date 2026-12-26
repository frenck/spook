import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanupProblems,
  suggestions,
} from "../../../src/editor/cleanup/analysis.ts";
import { fakeDocument } from "../../document.ts";

function document(text: string) {
  return fakeDocument(text);
}

const block = `- trigger:
    - 'platform': device # keep
      device_id: abc
  condition: []
  action:
    - service: light.turn_on
      data: {platform: preserve}
  sensor:
    - name: Porch
      state: "{{ trigger.id }}"
      attributes:
        action: preserve
        trigger: preserve
        condition: preserve
        platform: device`;

test("template cleanup changes only flow keys at original offsets across includes and packages", () => {
  for (const [domain, prefix, indent] of [
    ["template", "", 0],
    [undefined, "template porch:\n", 2],
    ["packages", "outside:\n  template:\n", 4],
    [
      undefined,
      "homeassistant:\n  packages:\n    outside:\n      template:\n",
      8,
    ],
    ["homeassistant", "packages:\n  outside:\n    template:\n", 6],
  ] as const) {
    const text = (
      "# 👻\n" +
      prefix +
      block.replace(/^/gm, " ".repeat(indent))
    ).replaceAll("\n", "\r\n");
    const doc = document(text);
    const issues = cleanupProblems(doc, domain, true, true);
    assert.deepEqual(
      issues.map((issue) => issue.code).sort(),
      [
        "cleanup.deviceTrigger",
        "service_renamed",
        "top_level_renamed",
        "top_level_renamed",
        "top_level_renamed",
        "trigger_platform",
      ],
      text,
    );
    const [device] = cleanupProblems(doc, domain, false, true);
    assert.equal(device.start, text.indexOf("device"));
    assert.equal(text.slice(device.start, device.end), "device");

    let edited = text;
    for (const { start, end, text: replacement } of suggestions(doc, domain)
      .flatMap((fix) => fix.changes)
      .sort((a, b) => b.start - a.start))
      edited = edited.slice(0, start) + replacement + edited.slice(end);
    assert.equal(
      edited,
      text
        .replace("trigger:", "triggers:")
        .replace("'platform':", "'trigger':")
        .replace("condition:", "conditions:")
        .replace("action:", "actions:")
        .replace("service:", "action:"),
    );
    assert.deepEqual(suggestions(document(edited), domain), []);
  }
});

test("ignore ambiguous template blocks and unrelated files", () => {
  for (const text of [
    block + "\n  triggers: []",
    block + "\n  actions: []",
    block + "\n  <<: {variables: {}}",
    block + "\n  variables: *shared",
    block + "\n  use_blueprint: {path: example.yaml}",
    block.replace("- trigger:", "- &shared trigger:"),
    block.replace("- trigger:", "- !custom\n  trigger:"),
    block + "\n  broken: [",
  ]) {
    const doc = document(text);
    assert.deepEqual(suggestions(doc, "template"), [], text);
    assert.deepEqual(cleanupProblems(doc, "template", true, true), [], text);
  }
  const doc = document(block);
  assert.deepEqual(cleanupProblems(doc, "fragment", true, true), []);
  assert.deepEqual(cleanupProblems(doc, undefined, true, true), []);
});
