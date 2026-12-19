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
