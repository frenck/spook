import assert from "node:assert/strict";
import test from "node:test";

import { targetKinds } from "../../../../src/editor/templates/arguments/targets.ts";
import type { Callable } from "../../../../src/editor/templates/template-functions.ts";

function call(name: string, index = 0, kind: Callable["kind"] = "function") {
  return { name, index, kind, used: [] };
}

test("complete IDs accepted by Home Assistant helpers without signatures", () => {
  for (const [kinds, helpers] of [
    [
      ["entity"],
      [
        "states",
        "state_attr",
        "has_value",
        "is_state",
        "is_state_attr",
        "entity_name",
        "is_hidden_entity",
        "config_entry_id",
        "device_id",
      ],
    ],
    [["device"], ["device_entities"]],
    [
      ["device", "entity"],
      ["device_name", "device_attr", "is_device_attr", "area_id", "floor_id"],
    ],
    [
      ["area", "device", "entity"],
      ["area_name", "labels"],
    ],
    [["area"], ["area_entities", "area_devices"]],
    [["floor", "device", "entity"], ["floor_name"]],
    [["floor"], ["floor_entities", "floor_areas"]],
    [
      ["label"],
      [
        "label_name",
        "label_description",
        "label_areas",
        "label_devices",
        "label_entities",
      ],
    ],
    [[], ["label_id", "areas", "floors", "integration_entities", "custom"]],
  ]) {
    for (const name of helpers) {
      assert.deepEqual(targetKinds(call(name), []), kinds, name);
      assert.deepEqual(targetKinds(call(name, 1), []), []);
      assert.deepEqual(targetKinds(call(name, 0, "filter"), []), []);
      assert.deepEqual(targetKinds(call(name, 0, "test"), []), []);
    }
  }
});

test("respect known keyword names with missing metadata", () => {
  const area = call("area_entities");
  const unavailable = [{ ...area, parameters: null }];
  assert.deepEqual(
    targetKinds({ ...area, keyword: "area_id_or_name" }, unavailable),
    ["area"],
  );
  assert.deepEqual(
    targetKinds({ ...area, keyword: "area_id" }, unavailable),
    [],
  );
  assert.deepEqual(
    targetKinds({ ...call("states"), keyword: "entity_id" }, []),
    ["entity"],
  );
});

test("resolve the actual argument in each live signature, including piped calls", () => {
  const catalog: Callable[] = [
    {
      ...call("area_name"),
      parameters: [{ name: "lookup_value", kind: "both", required: true }],
    },
    { ...call("area_name", 0, "filter"), parameters: [] },
    {
      ...call("custom", 0, "filter"),
      parameters: [
        { name: "value", kind: "positional", required: true },
        { name: "device_or_entity_id", kind: "both", required: true },
        { name: "label_id", kind: "keyword", required: false },
      ],
    },
    {
      ...call("custom", 0, "test"),
      parameters: [{ name: "entity_id", kind: "both", required: true }],
    },
    {
      ...call("states"),
      parameters: [{ name: "value", kind: "both", required: true }],
    },
  ];
  assert.deepEqual(targetKinds(call("area_name"), catalog), [
    "area",
    "device",
    "entity",
  ]);
  assert.deepEqual(targetKinds(call("area_name", 0, "filter"), catalog), []);
  assert.deepEqual(targetKinds(call("states"), catalog), []);
  assert.deepEqual(targetKinds(call("custom", 0, "test"), catalog), ["entity"]);
  const filter = call("custom", 1, "filter");
  assert.deepEqual(targetKinds(filter, catalog), ["device", "entity"]);
  assert.deepEqual(targetKinds({ ...filter, index: 2 }, catalog), []);
  assert.deepEqual(targetKinds({ ...filter, keyword: "label_id" }, catalog), [
    "label",
  ]);
  assert.deepEqual(
    targetKinds(
      { ...filter, keyword: "label_id", used: ["label_id"] },
      catalog,
    ),
    [],
  );
  assert.deepEqual(
    targetKinds(
      { ...filter, index: 2, keyword: "device_or_entity_id" },
      catalog,
    ),
    [],
  );
});

test("expand accepts additional positional entity IDs even when piped", () => {
  for (const kind of ["filter", "function"] as const) {
    const expand = call("expand", 2, kind);
    const catalog: Callable[] = [
      {
        ...expand,
        parameters: [{ name: "args", kind: "args", required: false }],
      },
    ];
    assert.deepEqual(targetKinds(expand, []), ["entity"]);
    assert.deepEqual(targetKinds(expand, catalog), ["entity"]);
    assert.deepEqual(targetKinds({ ...expand, keyword: "args" }, catalog), []);
  }
});
