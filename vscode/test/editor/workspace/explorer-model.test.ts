import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  affectsExplorer,
  explorerFolders,
} from "../../../src/editor/workspace/explorer-model.ts";

function fixture(offline = false) {
  return {
    client: {
      result: {
        capabilities: [
          "script.open",
          "automation.open",
          "dashboard.open",
          "automation.create",
          "automation.save",
        ],
      },
      async request(type: string) {
        if (type === "get_states")
          return [
            {
              entity_id: "script.hall",
              state: "on",
              attributes: { friendly_name: "Evening" },
            },
            {
              entity_id: "automation.hall",
              state: "off",
              attributes: { friendly_name: "Evening" },
            },
            {
              entity_id: "automation.a",
              state: "unavailable",
              attributes: { friendly_name: "Alarm" },
            },
          ];
        if (offline) throw new Error("offline");
        return [{ mode: "storage", url_path: "my-dash", title: "Control" }];
      },
    },
  } as unknown as Remote;
}

test("Explorer groups searchable documents by kind and keeps stable filenames and refs", async () => {
  const remote = fixture();
  const folders = await explorerFolders(remote);
  assert.deepEqual(
    folders.map((f) => f.label),
    ["Automations", "Scripts", "Dashboards"],
  );
  const files = folders.flatMap((f) => f.children);
  assert.deepEqual(
    files.map((f) => [f.label, f.filename, f.status]),
    [
      ["Alarm", "a.yaml", "Unavailable"],
      ["Evening", "hall.yaml", "Disabled"],
      ["Evening", "script.hall.yaml", "Running"],
      ["Control", "dashboard.my-dash.yaml", undefined],
    ],
  );
  assert.deepEqual(files[2].ref, { kind: "script", id: "script.hall" });
  assert.ok(files.every((f) => f.remote === remote));
});

test("mark an unavailable folder without hiding other results", async () => {
  const folders = await explorerFolders(fixture(true));
  assert.equal(folders[2].unavailable, true);
  assert.equal(folders[2].children.length, 0);
  assert.equal(folders[0].children.length, 2);
});

test("refresh only for relevant additions, removals, renames and state transitions", () => {
  const before = { state: "on", attributes: { friendly_name: "Hall" } };
  const changed = (entity_id: string, old_state: unknown, new_state: unknown) =>
    affectsExplorer({ data: { entity_id, old_state, new_state } });
  assert.ok(!changed("light.hall", before, null));
  assert.ok(
    !changed("automation.hall", before, { ...before, last_updated: "today" }),
  );
  assert.ok(changed("automation.hall", null, before));
  assert.ok(changed("script.hall", before, null));
  assert.ok(changed("script.hall", before, { ...before, state: "off" }));
  assert.ok(
    changed("script.hall", before, {
      ...before,
      attributes: { friendly_name: "Home" },
    }),
  );
});
