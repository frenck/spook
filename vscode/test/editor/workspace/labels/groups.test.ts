import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import type {
  ExplorerFile,
  ExplorerFolder,
} from "../../../../src/editor/workspace/explorer-model.ts";
import { groupByLabel } from "../../../../src/editor/workspace/labels/groups.ts";

const remote = { name: "House" } as Remote;
function file(id: string, label: string, labels?: string[]): ExplorerFile {
  return {
    remote,
    ref: { kind: "automation", id: "automation." + id },
    filename: id + ".yaml",
    label,
    labels,
    icon: "mdi:lamp",
    fallback: "zap",
    status: "Off",
    traceKey: id,
  };
}
function folder(children: ExplorerFile[]): ExplorerFolder {
  return {
    kind: "automation",
    remote,
    label: "Automations",
    children,
    categories: [],
    count: children.length,
    inFiles: 0,
    unavailable: false,
  };
}

test("flatten category membership, deduplicate names and keep a distinct file per appearance", () => {
  const shared = file("bed", "Bed", ["Night", "Kitchen", " Night ", "Kitchen"]);
  const loose = file("lamp", "Lamp");
  const root = folder([
    file("light", "Bed", ["Kitchen"]),
    file("alarm", "Alarm", ["Kitchen"]),
    loose,
  ]);
  root.categories.push({
    kind: "category",
    remote,
    scope: "automation",
    id: "room",
    label: "Room",
    children: [shared, file("door", "Door", ["  "])],
  });
  root.count = 5;
  const snapshot = structuredClone(root);
  const [grouped] = groupByLabel([root]);
  assert.deepEqual(root, snapshot);
  assert.notEqual(grouped, root);
  assert.equal(grouped.count, 5);
  assert.deepEqual(
    grouped.children.map((child) => child.label),
    ["Door", "Lamp"],
  );
  assert.deepEqual(
    grouped.categories.map((group) => group.label),
    ["Kitchen", "Night"],
  );
  const [kitchen, night] = grouped.categories;
  assert.deepEqual(
    kitchen.children.map((child) => child.filename),
    ["alarm.yaml", "bed.yaml", "light.yaml"],
  );
  assert.equal(night.children.length, 1);
  assert.notEqual(kitchen.children[1], night.children[0]);
  for (const group of grouped.categories) {
    const item = group.children.find((child) => child.ref === shared.ref);
    assert.notEqual(item, shared);
    assert.deepEqual(item, { ...shared, labelGroup: group.id });
    assert.equal(item?.remote, remote);
    assert.equal(group.scope, "automation");
  }
  assert.deepEqual(groupByLabel([grouped]), [grouped]);
});

test("stable label IDs distinguish scopes, preserve unavailable folders and leave dashboards alone", () => {
  const label = "Outside / Patio 🌿";
  const entry = file("garden", "Garden", [label]);
  const automation = folder([entry]);
  const script: ExplorerFolder = {
    ...folder([{ ...entry, ref: { kind: "script", id: "script.garden" } }]),
    kind: "script",
    label: "Scripts",
  };
  const dashboard: ExplorerFolder = {
    ...folder([{ ...entry, ref: { kind: "dashboard", id: "my-home" } }]),
    kind: "dashboard",
    label: "Dashboards",
  };
  const unavailable = { ...folder([]), unavailable: true };
  const roots = [automation, script, dashboard, unavailable];
  const grouped = groupByLabel(roots);
  assert.notEqual(grouped, roots);
  assert.equal(grouped[2], dashboard);
  assert.deepEqual(grouped[3], unavailable);
  assert.equal(grouped[1].categories[0].scope, "script");
  assert.notEqual(grouped[0].categories[0].id, grouped[1].categories[0].id);
  const previous = grouped[0].categories[0].id;
  const [updated] = groupByLabel([folder([file("a", "New", ["A"]), entry])]);
  assert.equal(updated.categories[1].id, previous);
});
