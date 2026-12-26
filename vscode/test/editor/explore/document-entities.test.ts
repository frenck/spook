import assert from "node:assert/strict";
import test from "node:test";

import type { QuickPickItem } from "vscode";

import type { Leaf } from "../../../src/editor/explore/tree/inventory.ts";
import { pickDocumentEntity, window } from "./quick-pick-host.ts";

function picker() {
  const rows: (QuickPickItem & { id?: string })[] = [];
  const notices: string[] = [];
  window.showInformationMessage = (message: string) => notices.push(message);
  window.showQuickPick = (items: typeof rows) => {
    rows.push(...items);
    return items.find((item) => item.id === "sensor.temp");
  };
  return { rows, notices };
}

test("group repeated literal targets and Jinja reads without exposing their source", async () => {
  const text = `triggers:
  - trigger: state
    entity_id: sensor.temp
conditions:
  - condition: state
    entity_id: light.hall
actions:
  - action: script.run_scene
  - action: script.turn_on
    target:
      entity_id: script.run_scene
  - action: notify.send_message
    data:
      secret: !secret sensor.hidden
      message: >-
        {{ states('sensor.temp') }} {{ states.sensor.temp.state }}
        {{ is_state("light.hall", "off") }} {{ state_attr('sensor.missing', 'key') }}
        {# {{ is_state("sensor.private", "on") }} #}
        {{ states('sensor.dynamic' ~ suffix) }}
        Do not expose this text.
`;
  const leaf: Leaf = {
    kind: "entity",
    id: "sensor.temp",
    name: "Temperature",
    entity: { id: "sensor.temp", state: "12", unit: "°C" },
    labels: [],
    search: "",
  };
  const entities = new Map([
    [leaf.id, leaf],
    ["light.hall", { ...leaf, id: "light.hall", name: "Hall", disabled: true }],
  ]);
  const { rows } = picker();
  assert.equal(
    await pickDocumentEntity(text, "automation", entities),
    "sensor.temp",
  );
  const items = rows.filter((row) => row.id);
  assert.deepEqual(
    items.map((row) => row.id),
    ["script.run_scene", "sensor.missing", "light.hall", "sensor.temp"],
  );
  assert.match(items[0].detail!, /2 uses/);
  assert.equal(items[2].description, "Disabled");
  assert.match(items[3].detail!, /3 uses/);
  assert.equal(items[3].description, "12 °C");
  assert.doesNotMatch(
    JSON.stringify(rows),
    /hidden|private|dynamic|expose this text/,
  );
});

test("dashboard layout and projected script sections resolve only real references", async () => {
  const { rows } = picker();
  await pickDocumentEntity(
    "views:\n  - cards:\n      - type: tile\n        entity: light.hall\n      - type: custom:widget\n        entity: sensor.ignore",
    "dashboard",
    new Map(),
  );
  await pickDocumentEntity(
    "    sequence:\n      - action: script.lights\n        data: {message: sensor.ignore}",
    "script",
    new Map(),
  );
  assert.deepEqual(
    rows.flatMap((row) => row.id ?? []),
    ["light.hall", "script.lights"],
  );
});

test("explain empty or invalid documents without opening a picker", async () => {
  const { rows, notices } = picker();
  await pickDocumentEntity("sequence: []", "script", new Map());
  await pickDocumentEntity("sequence: [", "script", new Map());
  assert.equal(rows.length, 0);
  assert.match(notices[0], /No literal/);
  assert.match(notices[1], /YAML errors/);
});

test("search the full inventory beyond the first 250 rows by alias, location and state", async () => {
  const { pickEntity } = await import("./quick-pick-host.ts");
  const leaves: Leaf[] = Array.from({ length: 300 }, (_, i) => ({
    kind: "entity",
    id: "light.lamp_" + i,
    name: "Lamp " + i,
    detail: "Kitchen",
    labels: [],
    entity: { id: "light.lamp_" + i, state: "unavailable" },
    search: i === 299 ? "Sunshine" : "",
  }));
  let changed: (query: string) => void;
  let accept: () => void;
  let disposed = false;
  window.createQuickPick = () => ({
    items: [] as { id: string }[],
    get activeItems() {
      return this.items.slice(0, 1);
    },
    onDidChangeValue(fn: typeof changed) {
      changed = fn;
    },
    onDidAccept(fn: typeof accept) {
      accept = fn;
    },
    onDidHide() {},
    show() {
      assert.equal(this.items.length, 250);
      changed("KITCHEN sunshine Unavailable");
      assert.equal(this.items.length, 1);
      accept();
    },
    dispose() {
      disposed = true;
    },
  });
  assert.equal(
    (
      await pickEntity(
        "Home",
        leaves,
        "Find entity",
        new AbortController().signal,
      )
    )?.leaf.id,
    "light.lamp_299",
  );
  assert.ok(disposed);
});
