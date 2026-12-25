import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import type { Leaf } from "../../../src/editor/explore/tree/inventory.ts";
import { answerLists } from "./quick-pick.ts";
import { env, inspectEntity, pickEntity, window } from "./quick-pick-host.ts";

const lamp: Leaf = {
  kind: "entity",
  id: "light.keuken_plafond",
  name: "Keuken plafond",
  search: "",
  labels: [],
  integrations: ["hue"],
  domainTitles: {
    "component.light.title": "Verlichting",
    "component.hue.title": "Philips Hue",
  },
  entity: { id: "light.keuken_plafond", state: "on" },
};
const other: Leaf = {
  ...lamp,
  id: "switch.keuken",
  name: "Keuken schakelaar",
  integrations: undefined,
  entity: { id: "switch.keuken", state: "off" },
};

type Row = { leaf: Leaf; label: string; description: string; detail: string };
type Choice = { action?: string; description?: string; detail?: string };

function finder(leaves: Leaf[]) {
  const controller = new AbortController();
  let input!: (value: string) => void;
  let close!: () => void;
  const picker = {
    items: [] as Row[],
    activeItems: [] as Row[],
    value: "",
    onDidChangeValue(fn: typeof input) {
      input = fn;
    },
    onDidAccept() {},
    onDidHide(fn: typeof close) {
      close = fn;
    },
    hide() {
      close();
    },
    show() {},
    dispose() {},
  };
  window.createQuickPick = () => picker;
  const result = pickEntity("Home", leaves, "Find entity", controller.signal);
  return {
    picker,
    result,
    controller,
    type(query: string) {
      picker.value = query;
      input(query);
    },
  };
}

test("Find Entity pairs a translated domain with the literal ID and keeps the state literal", async () => {
  const h = finder([lamp]);
  const [row] = h.picker.items;

  assert.equal(row.label, "Keuken plafond");
  assert.equal(row.description, "on · Verlichting");
  assert.equal(row.detail, "light.keuken_plafond");

  h.controller.abort();
  assert.equal(await h.result, undefined);
});

test("Find Entity matches the same row by translated domain or literal ID", async () => {
  const h = finder([lamp, other]);
  const ids = () => h.picker.items.map((row) => row.leaf.id);

  h.type("verlichting");
  assert.deepEqual(ids(), ["light.keuken_plafond"]);

  h.type("switch.keuken");
  assert.deepEqual(ids(), ["switch.keuken"]);

  h.controller.abort();
  await h.result;
});

test("inspector pairs translated integration and domain names with literal IDs", async () => {
  const items: Choice[] = [];
  let title = "";
  answerLists(window, (picks: Choice[], list) => {
    items.push(...picks);
    title = list.title!;
  });
  env.clipboard.writeText = () => {};
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    name: "Home",
    client: { result: { capabilities: [] as string[] } },
  } as unknown as Remote;

  await inspectEntity(remote, lamp, () => true, false);

  const copy = items.find((item) => item.action === "copy");
  assert.equal(copy?.description, "light.keuken_plafond");
  assert.equal(copy?.detail, "Integration · Philips Hue (hue)");

  const external = items.find((item) => item.action === "openEntity");
  assert.equal(external?.description, "light.keuken_plafond");

  assert.equal(title, "Keuken plafond · on · Home");
});
