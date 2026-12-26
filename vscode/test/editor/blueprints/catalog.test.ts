import assert from "node:assert/strict";
import test from "node:test";

import {
  type BlueprintKind,
  blueprints,
} from "../../../src/editor/blueprints/catalog.ts";

function list(result: unknown, kind: BlueprintKind = "automation") {
  return blueprints(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        assert.equal(type, "blueprint/list");
        assert.deepEqual(fields, { domain: kind });
        return result as T;
      },
    },
    kind,
  );
}

test("list installed definitions for this domain and preserve selector constraints", async () => {
  const selector = {
    entity: { filter: [{ device_class: "motion", domain: "binary_sensor" }] },
  };
  const metadata = {
    domain: "automation",
    name: "Motion light",
    description: "Light a hallway.",
    input: {
      motion_entity: { name: "Motion sensor", selector },
      options: {
        name: "Timing",
        collapsed: true,
        input: { delay: { description: "Seconds", default: 0 } },
      },
    },
  };
  const path = "homeassistant/motion_light.yaml";
  assert.deepEqual(
    await list({
      [path]: { metadata },
      "broken.yaml": { error: "bad blueprint" },
    }),
    [
      {
        path,
        name: "Motion light",
        description: "Light a hallway.",
        inputs: [
          {
            id: "motion_entity",
            name: "Motion sensor",
            selector,
            required: true,
          },
          {
            id: "delay",
            name: "delay",
            section: "Timing",
            description: "Seconds",
            required: false,
            default: 0,
          },
        ],
      },
    ],
  );
  assert.deepEqual(await list({ [path]: { metadata } }, "script"), []);
});

test("hidden inputs and falsy defaults do not become mandatory", async () => {
  const input = {
    plain: null,
    enabled: { default: false },
    blank: { default: "" },
    unset: { default: null },
    hidden: { visible: false },
    conditional: { visible: [{ field: "enabled", value: true }] },
    advanced: {
      visible: { field: "enabled", value: true },
      input: { child: { visible: true } },
    },
    settings: { visible: true, input: { shown: { visible: true } } },
  };
  const [script] = await list(
    { "test.yaml": { metadata: { name: "Test", domain: "script", input } } },
    "script",
  );
  assert.deepEqual(
    script.inputs.filter((i) => i.required).map((i) => i.id),
    ["plain", "shown"],
  );
  assert.deepEqual(
    script.inputs
      .filter((i) => Object.hasOwn(i, "default"))
      .map((i) => i.default),
    [false, "", null],
  );
  assert.equal(
    script.inputs.find((i) => i.id === "child")?.section,
    "advanced",
  );
});

test("reject unsafe paths, errors and ambiguous inputs without losing valid siblings", async () => {
  const metadata = { name: "Lights", domain: "automation" };
  const result: Record<string, unknown> = { "valid.yaml": { metadata } };
  for (const path of [
    "/bad.yaml",
    "folder/../bad.yaml",
    ".hidden.yaml",
    "bad\\file.yaml",
    "bad//file.yaml",
    "https://bad.yaml",
    "{{ path }}.yaml",
    "a\nb.yaml",
    "other.txt",
  ])
    result[path] = { metadata };
  for (const [index, entry] of [
    null,
    { error: "failed", metadata },
    { metadata: { ...metadata, name: false } },
    ...[
      [],
      { dup: null, section: { input: { dup: {} } } },
      { group: { input: { nested: { input: {} } } } },
      { bad: 42 },
      { bad: { selector: "entity" } },
      { "<<": null },
    ].map((input) => ({ metadata: { ...metadata, input } })),
  ].entries())
    result[index + ".yaml"] = entry;
  assert.deepEqual(await list(result), [
    { path: "valid.yaml", name: "Lights", inputs: [] },
  ]);
  assert.deepEqual(await list(null), []);
});
