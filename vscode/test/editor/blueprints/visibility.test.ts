import assert from "node:assert/strict";
import test from "node:test";

import { blueprints } from "../../../src/editor/blueprints/catalog.ts";
import { resolvedInputs } from "../../../src/editor/blueprints/visibility.ts";

async function catalog(input: Record<string, unknown>) {
  const [blueprint] = await blueprints(
    {
      async request<T>() {
        return {
          "example.yaml": {
            metadata: { name: "Example", domain: "script", input },
          },
        } as T;
      },
    },
    "script",
  );
  return blueprint.inputs;
}

test("combine section and input rules with defaults before requiring visible fields", async () => {
  const inputs = await catalog({
    mode: { default: "night" },
    enabled: { default: true },
    settings: {
      visible: { field: "enabled", value: true },
      input: {
        lamp: {
          visible: [
            { field: "mode", operator: "in", value: ["night", "away"] },
            { field: "override", operator: "not_exists" },
          ],
        },
        fan: {
          visible: { field: "mode", operator: "not_in", value: ["night"] },
        },
        delay: { default: 0 },
      },
    },
    hidden: { visible: false, input: { other: { visible: true } } },
  });
  assert.ok(inputs.every((input) => !input.required));
  function status(values: Record<string, unknown>) {
    const resolved = resolvedInputs(inputs, new Map(Object.entries(values)));
    return resolved.map((input) =>
      input.hidden ? "hidden" : input.required ? "required" : "optional",
    );
  }
  assert.deepEqual(status({}), [
    "optional",
    "optional",
    "required",
    "hidden",
    "optional",
    "hidden",
  ]);
  assert.deepEqual(status({ mode: "away", override: false }), [
    "optional",
    "optional",
    "hidden",
    "required",
    "optional",
    "hidden",
  ]);
  assert.deepEqual(status({ enabled: null }), [
    "optional",
    "optional",
    "hidden",
    "hidden",
    "hidden",
    "hidden",
  ]);
  assert.ok(
    inputs.every((input) => !input.required && input.hidden === undefined),
  );
});

test("hidden inputs stop contributing even with defaults and earlier dependents", async () => {
  const inputs = await catalog({
    first: { visible: { field: "second", operator: "exists" } },
    second: { visible: { field: "third", value: "on" } },
    third: { visible: false, default: "on" },
    later: { visible: { field: "third", operator: "not_exists" } },
  });
  const values = new Map([["second", "present"]]);
  const result = resolvedInputs(inputs, values);
  assert.deepEqual(
    result.filter((input) => input.hidden).map((input) => input.id),
    ["first", "second", "third"],
  );
  assert.equal(result[3].required, true);
  assert.equal(values.get("second"), "present");
});

test("match Home Assistant existence, membership and numeric boolean comparisons", async () => {
  const inputs = await catalog({
    exists: { visible: { field: "value", operator: "exists" } },
    absent: { visible: { field: "value", operator: "not_exists" } },
    equals: { visible: { field: "value", operator: "eq", value: 0 } },
    different: { visible: { field: "value", operator: "not_eq", value: 0 } },
    member: { visible: { field: "value", operator: "in", value: [true] } },
    unconditional: { visible: [] },
  });
  function shown(value: unknown) {
    return resolvedInputs(inputs, new Map([["value", value]]))
      .filter((input) => !input.hidden)
      .map((input) => input.id);
  }
  for (const value of [undefined, null, ""])
    assert.deepEqual(shown(value), ["absent", "different", "unconditional"]);
  for (const value of [false, 0])
    assert.deepEqual(shown(value), ["exists", "equals", "unconditional"]);
  for (const value of [true, 1])
    assert.deepEqual(shown(value), [
      "exists",
      "different",
      "member",
      "unconditional",
    ]);
  for (const value of ["0", [], {}])
    assert.deepEqual(shown(value), ["exists", "different", "unconditional"]);
});

test("a hidden field stays hidden when a later removal would make its rule pass", async () => {
  const inputs = await catalog({
    early: { visible: { field: "later", operator: "not_exists" } },
    later: { visible: false, default: 1 },
  });
  assert.ok(
    resolvedInputs(inputs, new Map()).every(
      (input) => input.hidden && !input.required,
    ),
  );
});

test("do not treat invalid visibility rules as unconditional inputs", async () => {
  for (const visible of [
    { field: "mode", operator: "unknown", value: 1 },
    { field: "mode", operator: "in", value: "day" },
    { field: "mode", operator: "not_exists", value: false },
    { field: "mode", value: null },
    { field: "mode", value: "day", extra: true },
  ]) {
    const items = await blueprints(
      {
        async request<T>() {
          return {
            "broken.yaml": {
              metadata: {
                domain: "script",
                name: "Example",
                input: { item: { visible } },
              },
            },
          } as T;
        },
      },
      "script",
    );
    assert.deepEqual(items, []);
  }
});
