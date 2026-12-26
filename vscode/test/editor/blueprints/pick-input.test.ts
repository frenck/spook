import assert from "node:assert/strict";
import test from "node:test";

import type { InputBoxOptions, QuickPickOptions } from "vscode";

import { homeData } from "../../../src/editor/home/home-data.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { linkedName, messageLink } from "../../message-link.ts";

const { window } = fakeVscode();

const { pickInput } =
  await import("../../../src/editor/blueprints/pick-input.ts");

type Row = { label: string; value: unknown; picked: boolean };
function fixture() {
  let active = true;
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states")
          return [
            {
              entity_id: "light.hall",
              state: "on",
              attributes: { friendly_name: "Hall light" },
            },
            { entity_id: "light.other", state: "off" },
            { entity_id: "light.disabled", state: "off" },
            {
              entity_id: "binary_sensor.door",
              state: "off",
              attributes: { device_class: "door" },
            },
            {
              entity_id: "binary_sensor.motion",
              state: "on",
              attributes: { device_class: "motion" },
            },
          ] as T;
        assert.equal(type, "spook/editor/target_registry");
        return {
          entities: [
            { id: "light.hall", integrations: ["hue"], device_id: "lamp" },
            { id: "light.other", integrations: ["demo"] },
            { id: "light.disabled", disabled: true },
            { id: "binary_sensor.door", device_id: "lamp" },
            { id: "binary_sensor.motion", device_id: "tv" },
          ],
          devices: [
            { id: "lamp", integrations: ["hue"] },
            { id: "tv", integrations: ["cast"] },
          ],
          floors: [{ id: "up" }],
          areas: [{ id: "kitchen" }],
          labels: [{ id: "party" }],
        } as T;
      },
    },
    ["target.registry"],
  );
  const pick = (selector: Record<string, unknown>, previous?: unknown) =>
    pickInput(
      { id: "input", name: "Input", required: true, selector },
      previous,
      data,
      () => active,
    );
  window.showInputBox = () => assert.fail("Unexpected text prompt");
  window.showQuickPick = (rows: Row[]) => rows[0];
  return {
    pick,
    disconnect() {
      active = false;
    },
  };
}

test("filter live entities and devices by integration, domain, class and exclusions", async () => {
  const { pick } = fixture();
  window.showQuickPick = (rows: Row[]) => {
    assert.equal(rows.length, 1);
    return rows[0];
  };
  assert.deepEqual(
    await pick({
      entity: { filter: [{ domain: "light", integration: "hue" }] },
    }),
    { value: "light.hall" },
  );
  assert.deepEqual(
    await pick({
      entity: { domain: "light", exclude_entities: ["light.hall"] },
    }),
    { value: "light.other" },
  );
  assert.deepEqual(
    await pick({
      entity: { filter: { domain: "binary_sensor", device_class: "motion" } },
    }),
    { value: "binary_sensor.motion" },
  );
  assert.deepEqual(
    await pick({ device: { filter: { integration: "cast" } } }),
    { value: "tv" },
  );
  for (const [kind, id] of [
    ["area", "kitchen"],
    ["label", "party"],
    ["floor", "up"],
  ])
    assert.deepEqual(await pick({ [kind]: null }), { value: id });
});

test("use a target mapping for one light and group multiple target kinds", async () => {
  const { pick } = fixture();
  const selector = { target: { entity: [{ domain: "light" }] } };
  window.showQuickPick = (rows: Row[], options: QuickPickOptions) => {
    assert.equal(options.canPickMany, true);
    assert.ok(!rows.some((row) => row.value === "binary_sensor.motion"));
    return rows.filter((row) => row.label === "Hall light");
  };
  assert.deepEqual(await pick(selector), {
    value: { entity_id: "light.hall" },
  });
  window.showQuickPick = (rows: Row[]) => rows.filter((row) => row.picked);
  const old = {
    entity_id: ["light.hall", "light.other"],
    area_id: ["kitchen"],
  };
  assert.deepEqual(await pick(selector, old), { value: old });
});

test("preserve option types and preselect multiple values", async () => {
  const { pick } = fixture();
  assert.deepEqual(await pick({ boolean: null }), { value: true });
  window.showQuickPick = (rows: Row[]) => {
    assert.equal(rows[0].label, "Quiet mode");
    assert.ok(rows[0].picked);
    return rows;
  };
  assert.deepEqual(
    await pick(
      {
        select: {
          multiple: true,
          options: [{ label: "Quiet mode", value: "quiet" }, "on"],
        },
      },
      ["quiet"],
    ),
    { value: ["quiet", "on"] },
  );
});

test("validate numeric bounds and preserve text as text", async () => {
  const { pick } = fixture();
  window.showInputBox = (options: InputBoxOptions) => {
    assert.equal(options.value, "0");
    assert.ok(options.validateInput?.("11"));
    assert.ok(options.validateInput?.("NaN"));
    assert.equal(options.validateInput?.("2.5"), undefined);
    assert.match(options.prompt!, /Lamp/);
    assert.doesNotMatch(options.prompt!, messageLink);
    return "2.5";
  };
  const unit_of_measurement = linkedName;
  assert.deepEqual(
    await pick({ number: { min: 0, max: 10, unit_of_measurement } }, 0),
    { value: 2.5 },
  );
  window.showInputBox = () => "false";
  assert.deepEqual(await pick({ text: null }), { value: "false" });
});

test("parse structured YAML while refusing tags, anchors, aliases and duplicate keys", async () => {
  const { pick } = fixture();
  window.showInputBox = (options: InputBoxOptions) => {
    for (const text of [
      "!secret key",
      "!!str hello",
      "&a 2",
      "*a",
      "[&a 1,*a]",
      "{a: 1,a: 2}",
      ".nan",
      "{<<: 1}",
      "{",
    ])
      assert.ok(options.validateInput?.(text), text);
    return "{minutes: 5}";
  };
  assert.deepEqual(await pick({ duration: {} }), { value: { minutes: 5 } });
});

test("cancelled or stale choices never produce values", async () => {
  const { pick, disconnect } = fixture();
  window.showQuickPick = () => undefined;
  assert.equal(await pick({ boolean: null }), undefined);
  window.showInputBox = () => {
    disconnect();
    return "stale";
  };
  assert.equal(await pick({ text: null }), undefined);
  assert.equal(await pick({ boolean: null }), undefined);
});

test("the current single value is first and integration names are searchable", async () => {
  const { pick } = fixture();
  window.showQuickPick = (rows: { value: string; detail: string }[]) => {
    assert.match(rows[0].detail, /Current selection.*demo/);
    return rows[0];
  };
  assert.deepEqual(
    await pick(
      { entity: { include_entities: ["light.hall", "light.other"] } },
      "light.other",
    ),
    { value: "light.other" },
  );
});

test("explain why a missing live choice falls back to YAML", async () => {
  const { pick } = fixture();
  window.showInputBox = (options: InputBoxOptions) => {
    assert.match(options.prompt!, /No matching choices/);
    return undefined;
  };
  assert.equal(
    await pick({ entity: { domain: "alarm_control_panel" } }),
    undefined,
  );
});

test("choices that could not be loaded are not the same as none", async () => {
  const data = homeData(
    { request: async () => Promise.reject(new Error("No answer")) },
    ["target.registry"],
  );
  const prompts: (string | undefined)[] = [];
  window.showInputBox = ({ prompt }: InputBoxOptions) => {
    prompts.push(prompt);
    return undefined;
  };
  for (const type of ["area", "entity"])
    await pickInput(
      { id: "input", name: "Input", required: true, selector: { [type]: {} } },
      undefined,
      data,
      () => true,
    );
  assert.equal(prompts.length, 2);
  for (const prompt of prompts)
    assert.match(prompt!, /Could not load the choices/);
});

test("entities can still be chosen when only their states are there", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type !== "get_states") throw new Error("No answer");
        return [{ entity_id: "light.hall", state: "on" }] as T;
      },
    },
    ["target.registry"],
  );
  window.showQuickPick = (rows: Row[]) => rows[0];
  assert.deepEqual(
    await pickInput(
      { id: "input", name: "Input", required: true, selector: { entity: {} } },
      undefined,
      data,
      () => true,
    ),
    { value: "light.hall" },
  );
});

test("a text or number that is a mapping now starts empty", async () => {
  const { pick } = fixture();
  const started: (string | undefined)[] = [];
  window.showInputBox = ({ value }: InputBoxOptions) => {
    started.push(value);
    return undefined;
  };
  await pick({ text: {} }, { from: "elsewhere" });
  await pick({ number: {} }, [1]);
  await pick({ text: {} }, "Hall");
  assert.deepEqual(started, ["", "", "Hall"]);
});

test("a device input can require a sensor with a specific live class", async () => {
  const { pick } = fixture();
  assert.deepEqual(
    await pick({
      device: { entity: { domain: "binary_sensor", device_class: "motion" } },
    }),
    { value: "tv" },
  );
});
