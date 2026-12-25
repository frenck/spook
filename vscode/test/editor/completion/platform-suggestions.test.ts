import assert from "node:assert/strict";
import test from "node:test";

import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import {
  describe,
  suggestions,
} from "../../../src/editor/completion/suggestions.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

function cursor(draft: string) {
  const offset = draft.indexOf("|");
  const span = automationPosition(draft.replace("|", ""), offset);
  assert.ok(span, draft);
  return span;
}

function home() {
  return homeData(
    {
      async subscribe(type, _, listener) {
        const id = type.startsWith("trigger")
          ? "light.turned_on"
          : "light.is_on";
        listener({
          [id]: {
            target: { entity: [{ domain: ["light"] }] },
            fields: {
              behavior: {
                required: true,
                selector: { automation_behavior: {} },
              },
            },
          },
        });
        return () => {};
      },
      async request<T>(type: string, args?: Record<string, unknown>) {
        if (type === "get_states")
          return [
            {
              entity_id: "light.hall",
              state: "on",
              attributes: { brightness: 80 },
            },
            { entity_id: "sensor.lux", state: "38" },
          ] as T;
        assert.equal(type, "spook/editor/platform_schema");
        if (!args?.platform)
          return {
            platforms: ["state", "numeric_state"],
            base: {
              properties: { alias: {}, note: {}, enabled: {}, platform: {} },
            },
          } as T;
        if (args.platform === "state")
          return {
            schema: {
              properties: {
                platform: {},
                entity_id: {},
                to: {},
                attribute: {},
              },
              required: ["platform", "entity_id"],
            },
          } as T;
        return {
          schema: {
            properties: {
              behavior: {
                enum:
                  args.kind === "trigger" ? ["first", "each"] : ["any", "all"],
              },
            },
          },
        } as T;
      },
    },
    ["platform.schema"],
  );
}

test("suggestions combine classic names, subscribed platforms and required fields", async () => {
  const data = home();
  const start = "triggers:\n  - trigger: ";
  const items = await suggestions(data, cursor(start + "|"), "");
  assert.deepEqual(
    items.map((item) => item.label),
    ["state", "numeric_state", "light.turned_on"],
  );
  const fields = await suggestions(
    data,
    cursor(start + "state\n    to: 'on'\n    |"),
    "",
  );
  assert.deepEqual(
    fields.map((item) => item.label),
    ["entity_id", "attribute"],
  );
  assert.ok(fields[0].required);
  const hover = await describe(data, cursor(start + "st|ate"), "state");
  assert.equal(hover?.description, "Required fields — entity_id");
});

test("dotted triggers and nested conditions use their own options and target filters", async () => {
  const data = home();
  const trigger = "triggers:\n  - trigger: light.turned_on\n    ";
  const labels = async (text: string) =>
    (await suggestions(data, cursor(text), "")).map((item) => item.label);
  assert.deepEqual(await labels(trigger + "|"), [
    "target",
    "options",
    "alias",
    "note",
    "enabled",
  ]);
  const items = await suggestions(data, cursor(trigger + "|"), "");
  assert.deepEqual(
    items.filter((item) => item.opensMapping).map((item) => item.label),
    ["target", "options"],
  );
  assert.match(
    items.find(({ label }) => label === "note")!.description!,
    /keeps the note/,
  );
  assert.deepEqual(await labels(trigger + "target:\n      entity_id: |"), [
    "light.hall",
  ]);
  assert.deepEqual(await labels(trigger + "options:\n      behavior: |"), [
    "first",
    "each",
  ]);
  assert.deepEqual(
    await labels(
      "sequence:\n  - if:\n      - condition: light.is_on\n        options:\n          behavior: |",
    ),
    ["any", "all"],
  );
});

test("live entity attributes, state strings and draft trigger IDs keep YAML types", async () => {
  const data = home();
  const values = async (text: string) =>
    (await suggestions(data, cursor(text), "")).map((item) => item.insertText);
  const row = "trigger:\n  platform: state\n  entity_id: light.hall\n  ";
  assert.deepEqual(await values(row + "to: |"), ['"on"', '"off"']);
  assert.deepEqual(await values(row + "attribute: |"), ["brightness"]);
  assert.deepEqual(await values(row + "attribute: brightness\n  to: |"), []);
  assert.deepEqual(
    await values(
      row + "id: '01'\nconditions:\n  - condition: trigger\n    id: |",
    ),
    ['"01"'],
  );
});

test("trigger and condition hovers use their own platform fields and options", async () => {
  const data = home();
  const classic = await describe(
    data,
    cursor("triggers:\n  - trigger: st|ate"),
    "state",
  );
  assert.equal(classic?.card?.title, "state");
  assert.equal(classic?.card?.docs, "/docs/automation/trigger/");
  assert.deepEqual(classic?.card?.facts?.[0], {
    label: "Required",
    value: "entity_id",
  });
  const condition = "conditions:\n  - condition: light.is_on";
  const item = await describe(data, cursor(condition + "|"), "light.is_on");
  assert.equal(item?.card?.docs, "/docs/automation/condition/");
  assert.deepEqual(item?.card?.facts, [
    { label: "Target domains", value: "light" },
    { label: "Required", value: "behavior" },
  ]);
  const options = condition + "\n    options:\n      ";
  const key = await describe(
    data,
    cursor(options + "behav|ior: any"),
    "behavior",
  );
  assert.equal(key?.card?.value, "Required");
  assert.deepEqual(key?.card?.facts?.at(-1), {
    kind: "choices",
    label: "Choices",
    value: "any, all",
  });
  const value = await describe(data, cursor(options + "behavior: a|ny"), "any");
  assert.equal(value?.card?.value, "any");
});

test("state triggers show translated labels but insert raw quoted states", async () => {
  const data = home();
  data.stateLabels = async () => (_entity, state) =>
    state === "on" ? "Aan" : "Uit";
  const position = cursor(
    "triggers:\n  - trigger: state\n    entity_id: light.hall\n    to: |",
  );
  const items = await suggestions(data, position, "");
  assert.deepEqual(
    items.map((item) => [item.label, item.insertText, item.detail]),
    [
      ["on", '"on"', "Aan · Current state"],
      ["off", '"off"', "Uit · Binary state"],
    ],
  );
});
