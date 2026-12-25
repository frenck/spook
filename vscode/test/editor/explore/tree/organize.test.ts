import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import type {
  Branch,
  Leaf,
} from "../../../../src/editor/explore/tree/inventory.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const window={},workspace={};
 export const chooseDocumentIcon=()=>window.icon;
`);
const { window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(id, context, next) {
    return id === "vscode" || id.endsWith("/icon-picker.ts")
      ? { url: api, shortCircuit: true }
      : next(id, context);
  },
});
const { organizeHome } =
  await import("../../../../src/editor/explore/tree/organize.ts");
hooks.deregister();

function host() {
  const writes: unknown[] = [];
  const notices: string[] = [];
  const floor = { kind: "floor", id: "ground", name: "Ground" } as Branch;
  const area = { kind: "area", id: "hall", name: "Hall" } as Branch;
  const device = { kind: "device", id: "lamp", name: "Lamp" } as Branch;
  const entity = { kind: "entity", id: "light.bulb", name: "Bulb" } as Leaf;
  const label = { kind: "label", id: "lighting", name: "Lighting" } as Branch;
  const inputs: string[] = [];
  const selections: number[] = [];
  const nodes = new Set<unknown>([floor, area, device, entity, label]);
  const remote = {
    home: "https://house.test/",
    address: "https://house.test/",
    name: "House",
    client: {
      async request(type: string, fields: unknown) {
        writes.push([type, fields]);
      },
    },
  } as unknown as Remote;
  const state = {
    active: remote,
    registry: targetRegistry({
      labels: [label],
      floors: [floor],
      areas: [area],
      devices: [device],
      entities: [{ ...entity, device_id: device.id }],
    }),
    reloads: 0,
  };
  const data = {
    iconCatalog() {},
    async targets() {
      return state.registry;
    },
  } as unknown as HomeData;
  const tree = {
    homeData: () => data,
    location: (node: unknown) =>
      nodes.has(node) ? (node as Branch | Leaf) : undefined,
    async reload() {
      state.reloads++;
    },
  };
  workspace.isTrusted = true;
  window.icon = "mdi:home";
  window.showInputBox = async () => inputs.shift();
  window.showQuickPick = async (items: unknown[]) =>
    items[selections.shift() ?? 0];
  window.showWarningMessage = async (
    _: string,
    options: { modal: boolean; detail: string },
    choice: string,
  ) => {
    assert.ok(options.modal);
    assert.match(options.detail, /^House\n/);
    return choice;
  };
  window.showErrorMessage = window.showInformationMessage = (message: string) =>
    notices.push(message);
  window.setStatusBarMessage = () => {};
  return {
    state,
    inputs,
    selections,
    label,
    area,
    floor,
    device,
    entity,
    nodes,
    writes,
    notices,
    run: (
      action: "floor" | "area" | "move" | "rename",
      from?: unknown,
      to?: unknown,
    ) => organizeHome(tree, () => state.active, action, from, to),
  };
}
test("create a floor with level and icon and an area on that floor", async () => {
  const h = host();
  h.inputs.push(" Basement ", "-1", "Laundry");
  h.selections.push(1, 0);
  await h.run("floor");
  await h.run("area", h.floor);
  assert.deepEqual(h.writes, [
    [
      "config/floor_registry/create",
      { name: "Basement", level: -1, icon: "mdi:home" },
    ],
    ["config/area_registry/create", { name: "Laundry", floor_id: "ground" }],
  ]);
  assert.equal(h.state.reloads, 2);
});
test("moving a device never moves its entities explicitly and keyboard reset restores inheritance", async () => {
  const h = host();
  await h.run("move", h.device, h.area);
  await h.run("move", h.entity, h.area);
  h.selections.push(1);
  await h.run("move", h.entity);
  assert.deepEqual(h.writes, [
    ["config/device_registry/update", { device_id: "lamp", area_id: "hall" }],
    [
      "config/entity_registry/update",
      { entity_id: "light.bulb", area_id: "hall" },
    ],
    [
      "config/entity_registry/update",
      { entity_id: "light.bulb", area_id: null },
    ],
  ]);
});
test("a switch of home, declined confirmation, registry refresh or lost trust cancels a move", async () => {
  for (const mode of ["switch", "decline", "refresh", "restricted"]) {
    const h = host();
    window.showWarningMessage = async () => {
      if (mode === "switch") h.state.active = { ...h.state.active };
      if (mode === "decline") return;
      if (mode === "refresh") h.state.registry = targetRegistry({});
      if (mode === "restricted") workspace.isTrusted = false;
      return "Move";
    };
    await h.run("move", h.entity, h.area);
    assert.deepEqual(h.writes, []);
  }
});
test("permission failure does not report success or leak server details", async () => {
  const h = host();
  Object.assign(h.state.active.client, {
    request: async () => {
      throw { code: "unauthorized", message: "private" };
    },
  });
  await h.run("move", h.device, h.area);
  assert.equal(h.state.reloads, 0);
  assert.match(h.notices[0], /administrator/);
  assert.doesNotMatch(h.notices[0], /private/);
});

test("renaming a registry item preselects the current name and updates only its display field", async () => {
  const h = host();
  for (const row of [h.floor, h.area, h.label, h.device, h.entity]) {
    window.showInputBox = async (input: {
      value: string;
      validateInput: (name: string) => string | undefined;
    }) => {
      assert.equal(input.value, row.name);
      assert.ok(input.validateInput("   "));
      assert.ok(input.validateInput("split\nname"));
      assert.equal(input.validateInput("New name"), undefined);
      return "  New name  ";
    };
    await h.run("rename", row);
  }
  assert.deepEqual(h.writes, [
    ["config/floor_registry/update", { floor_id: "ground", name: "New name" }],
    ["config/area_registry/update", { area_id: "hall", name: "New name" }],
    [
      "config/label_registry/update",
      { label_id: "lighting", name: "New name" },
    ],
    [
      "config/device_registry/update",
      { device_id: "lamp", name_by_user: "New name" },
    ],
    [
      "config/entity_registry/update",
      { entity_id: "light.bulb", name: "New name" },
    ],
  ]);
  assert.equal(h.state.reloads, 5);
});

test("cancelled, unchanged, synthetic and unregistered names never reach confirmation", async () => {
  const h = host();
  window.showWarningMessage = () => assert.fail("unexpected confirmation");
  h.inputs.push(" Hall ", "");
  await h.run("rename", h.area);
  await h.run("rename", h.area);
  await h.run("rename", h.area);
  window.showInputBox = () => assert.fail("unexpected input");
  for (const kind of ["group", "domain", "entity"]) {
    const row = { kind, id: "sensor.unregistered", name: "Test" };
    h.nodes.add(row);
    await h.run("rename", row);
  }
  assert.deepEqual(h.writes, []);
});

test("renaming revalidates the home, registry and trust after confirmation", async () => {
  for (const mode of ["switch", "decline", "refresh", "restricted"]) {
    const h = host();
    h.inputs.push("Changed");
    window.showWarningMessage = async () => {
      if (mode === "switch") h.state.active = { ...h.state.active };
      if (mode === "decline") return;
      if (mode === "refresh") h.state.registry = targetRegistry({});
      if (mode === "restricted") workspace.isTrusted = false;
      return "Rename";
    };
    await h.run("rename", h.entity);
    assert.deepEqual(h.writes, []);
  }
});

test("a tree that reloads while a prompt is open does not drop the change", async () => {
  const h = host();
  window.showInputBox = async () => {
    h.nodes.clear();
    return "Changed";
  };
  await h.run("rename", h.entity);
  assert.deepEqual(h.writes, [
    [
      "config/entity_registry/update",
      { entity_id: "light.bulb", name: "Changed" },
    ],
  ]);

  // A row that was gone before the start is still refused.
  await h.run("rename", h.entity);
  assert.equal(h.writes.length, 1);
});

test("a registry that changed during the prompt is reported", async () => {
  const h = host();
  h.inputs.push("Changed");
  window.showWarningMessage = async () => {
    h.state.registry = targetRegistry({});
    return "Rename";
  };
  await h.run("rename", h.entity);
  assert.deepEqual(h.writes, []);
  assert.match(h.notices[0], /The home changed/);
});
