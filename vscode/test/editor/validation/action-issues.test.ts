import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import {
  actionIssues,
  checkActions,
} from "../../../src/editor/validation/action-issues.ts";

const known = new Set([
  "light.turn_on",
  "light.turn_off",
  "switch.toggle",
  "custom.night",
  "script.welcome",
]);

test("flag unknown literal calls, including nested branches and legacy services", () => {
  const text = `actions:
  - choose:
      - sequence:
          - action: light.turn_on
            data:
              action: not.an_action
              sequence:
                - action: not.an_action
    default:
      - repeat:
          sequence:
            - service: light.turn_no # typo
  - action: custom.night
  - action: script.not_yet_loaded
  - action: demo.unregistered`;
  const issues = actionIssues(sections(text, "automation"), known);
  assert.deepEqual(
    issues.map(({ start, end, code, replacements }) => [
      text.slice(start, end),
      code,
      replacements,
    ]),
    [
      ["light.turn_no", "action.unknown", ["light.turn_on"]],
      ["demo.unregistered", "action.unknown", []],
    ],
  );
  assert.match(issues[1].message, /demo\.unregistered/);
  assert.ok(issues[1].code === "action.unknown");
  assert.deepEqual(issues[1].gone, {
    finds: "action",
    id: "demo.unregistered",
  });
  assert.deepEqual(actionIssues(sections(text, "automation"), new Set()), []);
});

test("package offsets, CRLF and quote styles survive corrections", () => {
  const text = [
    "# 👻",
    "automation lights:",
    "  - actions:",
    "      - action: 'ligth.turn_off'",
    "        data: {value: !secret name}",
    "script:",
    "  welcome:",
    "    sequence:",
    '      - action: "switch.toggl"',
  ].join("\r\n");
  const issues = actionIssues(sections(text, undefined), known);
  assert.deepEqual(
    issues.map(({ start, end, replacements }) => [
      text.slice(start, end),
      replacements,
    ]),
    [
      ["'ligth.turn_off'", ["'light.turn_off'"]],
      ['"switch.toggl"', ['"switch.toggle"']],
    ],
  );
});

test("skip templates, shared mappings, tags and ambiguous action definitions", () => {
  for (const step of [
    'action: "{{ choose_action }}"',
    "action: !input light.turn_no",
    "service: !secret light.turn_no",
    "action: light.turn_no\n    service: switch.toggle",
    "action: light.turn_no\n    service_template: light.turn_on",
    "action: light.turn_no\n    <<: *data",
    "action: &shared light.turn_no",
    "action: light.turn_no\n    data: *settings",
    "action: light.turn_no\n    data: [",
    "action: >-\n      light.turn_no",
    "action: light.",
  ]) {
    const text = "sequence:\n  - " + step;
    assert.deepEqual(
      actionIssues(
        [{ text, start: 0, end: text.length, kind: "script" }],
        known,
      ),
      [],
      step,
    );
  }
});

test("bound suggestions and diagnostics, never suggest invalid catalog strings", () => {
  const text = "sequence:\n" + "  - action: demo.a\n".repeat(110);
  const items = sections(text, "script");
  const catalog = new Set([
    "demo.a!",
    "demo.b",
    "demo.c",
    "demo.d",
    "demo.e",
    "demo.f",
    "demo.g",
  ]);
  const issues = actionIssues(items, catalog);
  assert.equal(issues.length, 100);
  assert.deepEqual(issues[0].replacements, [
    "demo.b",
    "demo.c",
    "demo.d",
    "demo.e",
    "demo.f",
  ]);
  assert.deepEqual(
    actionIssues(
      items,
      new Set(Array.from({ length: 5001 }, (_, i) => "demo." + i)),
    )[0].replacements,
    [],
  );
});

test("a service reload clears a warning and partial or stale responses never flag a call", async () => {
  const items = sections("actions:\n  - action: demo.hello", "automation");
  let services: unknown = { demo: { help: {} } };
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      return services as T;
    },
  });
  const run = () => checkActions(items, data, () => false);
  assert.equal((await run()).length, 1);
  let cancelled = false;
  const pending = checkActions(items, data, () => cancelled);
  cancelled = true;
  assert.deepEqual(await pending, []);
  services = { demo: { hello: {} } };
  data.invalidateActions();
  assert.deepEqual(await run(), []);
  services = { demo: { help: {}, broken: null } };
  data.invalidateActions();
  assert.deepEqual(await run(), []);
});

test("dashboard gestures share action corrections without response checks", () => {
  const text = `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: 'light.turn_no'
          data:
            service: demo.unknown
        hold_action:
          action: call-service
          service: switch.toggl
        double_tap_action:
          action: perform-action
          perform_action: custom.night
      - type: button
        tap_action:
          action: perform-action
          perform_action: script.local`;
  const issues = actionIssues(
    [{ kind: "dashboard", text, start: 0, end: text.length }],
    known,
    { custom: { night: { response: { optional: false } } } },
  );
  assert.deepEqual(
    issues.map(({ code, start, end, replacements }) => [
      code,
      text.slice(start, end),
      replacements,
    ]),
    [
      ["action.unknown", "'light.turn_no'", ["'light.turn_on'"]],
      ["action.unknown", "switch.toggl", ["switch.toggle"]],
    ],
  );
});

test("dashboard corrections skip shared, tagged and computed names", () => {
  for (const name of [
    "&shared light.turn_no",
    "!secret light.turn_no",
    '"{{ action }}"',
    ">-\n            light.turn_no",
  ]) {
    const text = `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: ${name}`;
    assert.deepEqual(
      actionIssues(
        [{ kind: "dashboard", text, start: 0, end: text.length }],
        known,
      ),
      [],
      name,
    );
  }
});
