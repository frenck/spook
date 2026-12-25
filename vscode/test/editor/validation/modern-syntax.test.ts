import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { stringify } from "yaml";

import {
  type DocumentKind,
  parseDraft,
} from "../../../src/editor/drafts/draft.ts";
import { validationLocations } from "../../../src/editor/navigation/yaml-path.ts";
import {
  configurationSyntaxFixes,
  syntaxFixes,
} from "../../../src/editor/validation/modern-syntax.ts";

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

function localChanges(text: string, domain?: string) {
  const fixes = configurationSyntaxFixes(
    { version: 1, getText: () => text },
    domain,
  );
  return fixes.flatMap((fix) => fix.changes).sort((a, b) => b.start - a.start);
}

test("offline upgrades keep package boundaries, tags, comments, quotes and line endings", () => {
  const text = [
    "homeassistant:",
    "  packages:",
    "    lighting:",
    "      automation hall:",
    "        - alias: 🌞",
    "          'trigger': [{platform: state}]",
    "          condition: !include tests.yaml",
    "          action:",
    "            - service: light.turn_on # service",
    "              data_template: {service: !secret name}",
    "      script:",
    "        hall:",
    "          sequence:",
    "            - wait_for_trigger: [{platform: event}]",
    "            - choose:",
    "                - sequence: [{service_template: !input action}]",
    "      light:",
    "        action: [{service: untouched}]",
  ].join("\r\n");
  let updated = text;
  for (const { start, end, text: value } of localChanges(text))
    updated = updated.slice(0, start) + value + updated.slice(end);
  assert.equal(
    updated,
    text
      .replace("'trigger'", "'triggers'")
      .replaceAll("platform:", "trigger:")
      .replace("condition:", "conditions:")
      .replace("action:", "actions:")
      .replace("service:", "action:")
      .replace("data_template:", "data:")
      .replace("service_template:", "action:"),
  );
});

test("offline fixes distinguish script and automation includes and refuse ambiguous YAML", () => {
  const script = "sequence: [{service: light.off}]";
  const automation = "action: [{service: light.off}]";
  assert.equal(localChanges(script, "script").length, 1);
  assert.equal(localChanges(automation, "automation").length, 2);
  assert.deepEqual(localChanges(script, "automation"), []);
  assert.deepEqual(localChanges(automation, "script"), []);
  assert.deepEqual(localChanges(automation), []);
  for (const text of [
    script + "\nbroken: [",
    script + "\nsequence: []",
    "sequence: [{service: one, action: two}]",
    "sequence: [{service_template: one, service: two}]",
    "sequence: &steps [{service: one}]\nvariables: *steps",
    "sequence: [{variables: {service: one, data_template: two}}]",
    "use_blueprint:\n  path: test\n  input:\n    sequence: [{service: one}]",
  ])
    assert.deepEqual(localChanges(text, "script"), [], text);
});

test("offline suggestions follow both the include domain and document revision", () => {
  let text =
    "- trigger: !include motion.yaml\n  action: [{service: script.start}]";
  const doc = { version: 1, getText: () => text };
  assert.deepEqual(configurationSyntaxFixes(doc, "script"), []);
  const fixes = configurationSyntaxFixes(doc, "automation");
  assert.deepEqual(
    fixes.map((fix) => fix.findings[0].code),
    ["top_level_renamed", "top_level_renamed", "service_renamed"],
  );
  const { start, end, text: value } = fixes[2].changes[0];
  text = text.slice(0, start) + value + text.slice(end);
  doc.version++;
  assert.equal(configurationSyntaxFixes(doc, "automation").length, 2);
  assert.deepEqual(configurationSyntaxFixes(doc, "template"), []);
});

test("do not rename quoted keys inside merged or computed mappings", () => {
  for (const sibling of [
    "<<: {action: light.turn_off}",
    "'{{ key }}': light.turn_off",
    '"[[computed]]": other',
  ]) {
    const row = `{"service": light.turn_on, ${sibling}}`;
    const yaml = "sequence: [" + row + "]";
    assert.equal(
      upgrade(yaml, "script", [["service_renamed", "sequence", 0, "service"]]),
      yaml,
    );
    assert.deepEqual(localChanges(yaml, "script"), []);
    const nested = `sequence: [{${sibling}, sequence: [{'service': light.turn_on}]}]`;
    assert.deepEqual(localChanges(nested, "script"), []);
    assert.equal(
      upgrade(nested, "script", [
        ["service_renamed", "sequence", 0, "sequence", 0, "service"],
      ]),
      nested,
    );
  }
  const root = "action: []\n<<: {actions: []}";
  assert.equal(
    upgrade(root, "automation", [["top_level_renamed", "action"]]),
    root,
  );
  assert.deepEqual(localChanges(root, "automation"), []);
  const adjacent = `sequence:
  - "<<": {action: light.turn_off}
    service: light.turn_on
  - 'service': light.turn_on # keep
  - "ser\\u0076ice": light.turn_on`;
  const start = adjacent.indexOf("'service'") + 1;
  assert.deepEqual(localChanges(adjacent, "script"), [
    { start, end: start + 7, text: "action" },
  ]);
});

test("quoted package upgrades preserve exact keys and skip unrelated package data", () => {
  const pkg = `lighting:
  automation hall:
    - "trigger": [{'platform': state}]
      'action':
        - choose:
            - sequence:
                - "service_template": "{{ service_name }}"
                  'data_template': {service: unused}
  script:
    lights:
      sequence: [{'service': light.turn_on}]
  other:
    sequence: [{service: untouched}]`.replaceAll("\n", "\r\n");
  for (const [domain, text] of [
    ["packages", pkg],
    ["homeassistant", "packages:\r\n  " + pkg.replaceAll("\r\n", "\r\n  ")],
  ]) {
    let output = text;
    for (const { start, end, text: value } of localChanges(text, domain)) {
      output = output.slice(0, start) + value + output.slice(end);
    }
    assert.equal(
      output,
      text
        .replace('"trigger"', '"triggers"')
        .replace("'platform'", "'trigger'")
        .replace("'action'", "'actions'")
        .replace('"service_template"', '"action"')
        .replace("'data_template'", "'data'")
        .replace("'service'", "'action'"),
    );
  }
  assert.deepEqual(localChanges(pkg, "homeassistant"), []);
});

test("do not modernize service fields belonging to another kind of action", () => {
  for (const sibling of [
    "device_id: abc, domain: custom, type: fire",
    "event: started",
    "condition: template",
    "delay: 1",
    "choose: []",
    "variables: {}",
    "parallel: []",
    "stop: done",
    "set_conversation_response: hello",
  ]) {
    for (const key of ["service", "service_template", "action"]) {
      const text = `sequence: [{${sibling}, ${key}: light.turn_on, data_template: {}}]`;
      assert.deepEqual(localChanges(text, "script"), [], text);
      assert.equal(
        upgrade(text, "script", [
          [
            key === "service" ? "service_renamed" : "template_keys",
            "sequence",
            0,
            key,
          ],
          ["template_keys", "sequence", 0, "data_template"],
        ]),
        text,
      );
    }
  }
  assert.deepEqual(
    localChanges(
      "sequence: [{event: hello, event_data_template: {}, service: light.turn_off}]",
      "script",
    ),
    [],
  );
});

test("entity_id, nested targets and event payloads keep their own valid upgrades", () => {
  const text = `sequence:
  - service: light.turn_on
    entity_id: light.hall
    data_template: {brightness_pct: 10}
  - service_template: "{{ action_name }}"
    target: {device_id: abc}
    data_template: {event: hello, delay: 2}
  - event: started
    event_data_template: {service: example}`;
  let output = text;
  for (const { start, end, text: value } of localChanges(text, "script"))
    output = output.slice(0, start) + value + output.slice(end);
  assert.equal(
    output,
    text
      .replace("service:", "action:")
      .replace("service_template:", "action:")
      .replaceAll("data_template:", "data:"),
  );
});

test("offline legacy syntax matches backend lint codes and source paths", () => {
  const cases: {
    kind: "automation" | "script";
    config: object;
    findings: [string, ...(string | number)[]][];
  }[] = JSON.parse(
    readFileSync(
      new URL(
        "../../../../tests/fixtures/editor_legacy_syntax.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const { kind, config, findings } of cases) {
    const text = stringify(config);
    const locate = validationLocations(text);
    const fixes = configurationSyntaxFixes(
      { version: 1, getText: () => text },
      kind,
    );
    const actual = fixes.flatMap((fix) =>
      fix.findings.map(({ code, span }) => [code, span.start, span.end]),
    );
    const expected = findings.map(([code, ...path]) => {
      const { key, exact } = locate(path);
      assert.ok(key && exact);
      return [code, key.start, key.end];
    });
    assert.deepEqual(actual.sort(), expected.sort(), text);
  }
});
