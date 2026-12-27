import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { actionSnippet } from "../../../src/editor/actions/action-insertion.ts";
import {
  actionDetails,
  actionGroups,
} from "../../../src/editor/actions/action-model.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { targetSlot } from "../../../src/editor/target-insertion/target-slot.ts";

function host() {
  const calls: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string) {
        calls.push(type);
        if (type === "get_services")
          return {
            weather: {
              forecast: {
                target: { entity: [{ domain: "weather" }] },
                name: "Get forecast",
                description: "Predict the weather",
                response: { optional: false },
                fields: {
                  settings: {
                    fields: { type: { required: true }, optional: {} },
                  },
                  "bad:$1": { required: true },
                  on: { required: true, example: "${200:bad}" },
                },
              },
            },
            custom: {
              device: {
                target: { device: [{}] },
                response: { optional: true },
              },
            },
            script: { hello: {} },
          } as T;
        assert.equal(type, "spook/editor/action_schema");
        return {
          schema: {
            type: "object",
            properties: {
              extra: { type: "string" },
              OFF: { type: "boolean" },
              entity_id: { type: "string" },
            },
            required: ["extra", "entity_id", "OFF"],
          },
        } as T;
      },
    },
    ["action.schema"],
  );
  return { data, calls };
}

function actionSlot(source: CompletionSource, offset: number) {
  const slot = targetSlot(source, offset);
  return slot?.kind === "action" ? slot : undefined;
}

function slot(
  text: string,
  kind: "script" | "automation" | "dashboard" = "automation",
) {
  return actionSlot(
    { kind, text: text.replace("|", ""), start: 0, current: () => true },
    text.indexOf("|"),
  );
}

test("search a live catalog by translated name, integration or description without loading each schema", async () => {
  const { data, calls } = host();
  const { actions } = await data.actions();
  const groups = actionGroups(actions, "WeathER Predict");
  assert.deepEqual(
    groups.map((g) => g.domain),
    ["weather"],
  );
  assert.equal(
    actionGroups(actions, "Get fore")[0].actions[0].id,
    "weather.forecast",
  );
  assert.equal(actionGroups(actions, "")[0].domain, "custom");
  assert.equal(await actionDetails(data, "custom.missing"), undefined);
  assert.deepEqual(calls, ["get_services"]);
});

test("use live metadata and schema for required fields, target and required response", async () => {
  const { data } = host();
  const details = await actionDetails(data, "weather.forecast");
  assert.ok(details);
  assert.equal(details.card.description, "Predict the weather");
  const point = slot("actions: [|]");
  assert.ok(point);
  assert.equal(
    actionSnippet(details, point),
    [
      "",
      "  - action: weather.forecast",
      "    target:",
      "      entity_id: $1",
      "    data:",
      "      type: $2",
      '      "on": $3',
      "      extra: $4",
      '      "OFF": $5',
      "    response_variable: $6",
    ].join("\n"),
  );
  const device = await actionDetails(data, "custom.device");
  assert.ok(device);
  assert.match(actionSnippet(device, point), /device_id: \$1/);
  assert.doesNotMatch(actionSnippet(device, point), /response_variable/);
});

test("preserve indentation in nested sequences and projected automation lists", async () => {
  const { data } = host();
  const details = await actionDetails(data, "script.hello");
  assert.ok(details);
  for (const [text, kind] of [
    ["actions:\n  - |", "automation"],
    ["action:\n  - service: |", "automation"],
    [
      "sequence:\r\n  - choose:\r\n      - conditions: []\r\n        sequence:\r\n          |",
      "script",
    ],
    ["sequence:\n  - parallel:\n      - sequence: []|", "script"],
    ["actions:\n  - if: []\n    then: []|", "automation"],
  ] as const) {
    const spot = slot(text, kind);
    assert.ok(spot, text);
    const raw = text.replace("|", "");
    const result =
      raw.slice(0, spot.start) +
      actionSnippet(details, spot) +
      raw.slice(spot.end);
    assert.match(result, /action: script.hello/);
    assert.doesNotThrow(() => parse(result));
  }
  const text = "- alias: Other\n  actions: []\n- actions: []\n  alias: Active";
  const section = sections(text, "automation")[1];
  const spot = actionSlot(
    { ...section, current: () => true },
    text.lastIndexOf("[]"),
  );
  assert.ok(spot);
  const result =
    text.slice(0, spot.start) +
    actionSnippet(details, spot) +
    text.slice(spot.end);
  assert.equal(parse(result)[1].actions[0].action, "script.hello");
});

test("do not rewrite existing steps, data, conditions, templates, anchored sequences or malformed YAML", () => {
  for (const text of [
    "triggers:\n  - |",
    "conditions:\n  - |",
    "actions:\n  - action: existing.id|",
    "actions:\n  - action: |\n    data: {}",
    "actions:\n  - action: notify.send\n    data:\n      sequence: []|",
    "variables:\n  actions: []|",
    "description: >\n  actions: []|",
    "actions: &shared\n  - |\nother: *shared",
    "actions: []| # keep",
    "actions:\n  - |\nalias: [",
    "use_blueprint: {}\nactions: []|",
  ])
    assert.equal(slot(text), undefined, text);
  assert.equal(slot("actions: []|", "dashboard"), undefined);
  assert.equal(slot("actions: []|", "script"), undefined);
});

test("sort and search groups by Home Assistant titles while preserving action IDs", () => {
  const actions = [
    { id: "assist_satellite.start", name: "Start" },
    { id: "assist_satellite.ask", name: "Ask" },
    { id: "z_custom.run" },
    { id: "ai_task.generate" },
  ];
  const titles = {
    "component.ai_task.title": "AI task",
    "component.z_custom.title": "Acme Music",
  };
  const groups = actionGroups(actions, "", titles);
  assert.deepEqual(
    groups.map((g) => g.name),
    ["Acme Music", "AI task", "Assist satellite"],
  );
  assert.equal(
    actionGroups(actions, "music run", titles)[0].domain,
    "z_custom",
  );
  assert.equal(actionGroups(actions, "z_custom", titles)[0].name, "Acme Music");
  assert.equal(groups[2].actions[0].id, "assist_satellite.ask");
});
