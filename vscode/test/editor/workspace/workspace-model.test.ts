import assert from "node:assert/strict";
import test from "node:test";

import {
  filePath,
  WorkspaceIndex,
} from "../../../src/editor/workspace/workspace-model.ts";

const automation = { kind: "automation", id: "automation.hall", key: "123" };
const script = { kind: "script", id: "script.hall", key: "123" };
const dashboard = { kind: "dashboard", id: "my-home", key: "my-home" };

test("workspace folders use the same YAML filenames as Explorer", () => {
  const index = new WorkspaceIndex([
    script,
    automation,
    dashboard,
    { ...automation, id: "automation.alarm", key: "opaque/id" },
  ]);
  assert.deepEqual(index.list("/"), ["automations", "scripts", "dashboards"]);
  assert.deepEqual(index.list("/automations"), ["alarm.yaml", "hall.yaml"]);
  assert.deepEqual(index.list("/scripts"), ["script.hall.yaml"]);
  assert.deepEqual(index.list("/dashboards"), ["dashboard.my-home.yaml"]);
  for (const folder of index.list("/")!) {
    for (const name of index.list("/" + folder)!) {
      const path = `/${folder}/${name}`;
      const entry = index.file(path)!;
      assert.equal(filePath(entry.ref), path);
      assert.equal(index.list(path), undefined);
    }
  }
  assert.deepEqual(index.file("/scripts/script.hall.yaml"), {
    ref: { kind: "script", id: "script.hall" },
    key: "123",
  });
});

test("empty folders remain browsable and returned values cannot mutate the index", () => {
  const index = new WorkspaceIndex([automation]);
  assert.deepEqual(index.list("/scripts"), []);
  index.list("/automations")!.pop();
  index.file("/automations/hall.yaml")!.ref.id = "automation.other";
  assert.deepEqual(index.list("/automations"), ["hall.yaml"]);
  assert.equal(index.file("/automations/hall.yaml")?.ref.id, automation.id);
});

test("only exact indexed paths resolve", () => {
  const index = new WorkspaceIndex([automation]);
  for (const path of [
    "/scripts/../automations/hall.yaml",
    "/automations//hall.yaml",
    "/automations/hall.yaml?query",
    "/automations/Hall.yaml",
    "/automations/unknown.yaml",
    "automations",
    "/automations/",
    "/.vscode",
  ]) {
    assert.equal(index.file(path), undefined);
    assert.equal(index.list(path), undefined);
  }
});

test("malformed listings and ambiguous draft identities fail closed", () => {
  for (const raw of [
    null,
    {},
    [null],
    [automation, automation],
    [automation, { ...automation, key: "another" }],
    [automation, { ...automation, id: "automation.other" }],
    [{ ...automation, key: " " }],
    [{ ...automation, key: 123 }],
    [{ ...automation, kind: "script" }],
    [{ ...automation, kind: "../automation" }],
    [{ ...automation, id: "automation../secret" }],
    [{ ...automation, id: 123 }],
    [{ ...dashboard, key: "another" }],
    ...["../other", "%2e%2e", "a\\b", "a/b", "a?b", "a#b", "", "a\0"].map(
      (id) => [{ kind: "dashboard", id, key: id }],
    ),
  ])
    assert.throws(() => new WorkspaceIndex(raw));
});

test("report exact Explorer changes when items are added or removed", () => {
  const before = new WorkspaceIndex([automation, script]);
  const after = new WorkspaceIndex([script, dashboard]);
  assert.deepEqual(after.changesSince(before), {
    created: ["/dashboards/dashboard.my-home.yaml"],
    deleted: ["/automations/hall.yaml"],
  });
  assert.deepEqual(before.changesSince(before), { created: [], deleted: [] });
});

test("scene folders can be empty, and their paths use entity IDs rather than storage keys", () => {
  const scene = { kind: "scene", id: "scene.night", key: "opaque/id" };
  assert.deepEqual(new WorkspaceIndex([], true).list("/scenes"), []);
  assert.equal(new WorkspaceIndex([], false).list("/scenes"), undefined);
  const index = new WorkspaceIndex([scene], true);
  assert.deepEqual(index.list("/scenes"), ["scene.night.yaml"]);
  const item = index.file("/scenes/scene.night.yaml")!;
  assert.equal(filePath(item.ref), "/scenes/scene.night.yaml");
  assert.equal(item.key, scene.key);
  assert.throws(() => new WorkspaceIndex([scene], false));
  assert.throws(
    () => new WorkspaceIndex([{ ...scene, id: "scene.../other" }], true),
  );
  assert.throws(
    () => new WorkspaceIndex([scene, { ...scene, id: "scene.other" }], true),
  );
});

test("a replacement under the same entity ID retires the old filename first", () => {
  const before = new WorkspaceIndex([automation]);
  const after = new WorkspaceIndex([{ ...automation, key: "456" }]);
  assert.deepEqual(after.changesSince(before), {
    deleted: ["/automations/hall.yaml"],
    created: ["/automations/hall.yaml"],
  });
});

test("documents that could not be read stay listed", () => {
  const broken = { kind: "automation", unreadable: "storage_error" };
  const before = new WorkspaceIndex([automation, script]);
  const after = new WorkspaceIndex([broken]);
  assert.equal(after.problem("/automations"), "storage_error");
  after.keepUnreadable(before);
  assert.equal(after.problem("/automations"), undefined);
  assert.deepEqual(after.list("/automations"), ["hall.yaml"]);
  assert.deepEqual(after.changesSince(before), {
    created: [],
    deleted: ["/scripts/script.hall.yaml"],
  });
});
