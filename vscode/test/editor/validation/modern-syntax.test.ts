import assert from "node:assert/strict";
import test from "node:test";
import {
  parseDraft,
  type DocumentKind,
} from "../../../src/editor/drafts/draft.ts";
import { syntaxFixes } from "../../../src/editor/validation/modern-syntax.ts";
import { validationLocations } from "../../../src/editor/navigation/yaml-path.ts";

function upgrade(
  text: string,
  kind: DocumentKind,
  entries: [string, ...(string | number)[]][],
) {
  const locate = validationLocations(text);
  const fixes = syntaxFixes(
    text,
    kind,
    parseDraft(text, kind),
    entries.map(([code, ...path]) => ({
      code,
      path,
      ...locate(path),
      message: "",
      severity: "info",
    })),
  );
  for (const { start, end, text: value } of fixes
    .flatMap((fix) => fix.changes)
    .sort((a, b) => b.start - a.start))
    text = text.slice(0, start) + value + text.slice(end);
  return text;
}

test("change only linted keys, preserving nested data, quotes and comments", () => {
  const text =
    "trigger: [{platform: state}]\r\naction:\r\n  - 'service': script.start # service\r\n    data_template: {service: example}\r\n";
  assert.equal(
    upgrade(text, "automation", [
      ["top_level_renamed", "trigger"],
      ["top_level_renamed", "action"],
      ["trigger_platform", "trigger", 0, "platform"],
      ["service_renamed", "action", 0, "service"],
      ["template_keys", "action", 0, "data_template"],
    ]),
    "triggers: [{trigger: state}]\r\nactions:\r\n  - 'action': script.start # service\r\n    data: {service: example}\r\n",
  );
});
test("no collisions between old and new names, competing migrations or missing fields", () => {
  for (const sibling of ["action", "service_template"]) {
    const text = "sequence: [{service: light.off, " + sibling + ": light.on}]";
    assert.equal(
      upgrade(text, "script", [
        ["service_renamed", "sequence", 0, "service"],
        ["template_keys", "sequence", 0, "service_template"],
        ["service_renamed", "sequence", 4, "service"],
      ]),
      text,
    );
  }
});
test("dashboard gestures change together, skipping incomplete reports and custom cards", () => {
  const text =
    "views: [{cards: [{type: button, tap_action: {action: 'call-service', service: light.turn_on, service_data: {brightness: 42}}}]}]";
  const issues: [string, ...(string | number)[]][] = [
    "action",
    "service",
    "service_data",
  ].map((name) => [
    "dashboard_call_service",
    "views",
    0,
    "cards",
    0,
    "tap_action",
    name,
  ]);
  assert.equal(
    upgrade(text, "dashboard", issues),
    text
      .replace("call-service", "perform-action")
      .replace("service:", "perform_action:")
      .replace("service_data", "data"),
  );
  assert.equal(upgrade(text, "dashboard", issues.slice(1)), text);
  const custom = text.replace("button", "custom:button");
  assert.equal(upgrade(custom, "dashboard", issues), custom);
});
