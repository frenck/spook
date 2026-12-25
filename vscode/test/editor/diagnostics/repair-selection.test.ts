import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { repairSelection } from "../../../src/editor/diagnostics/repair-selection.ts";

test("source resolution uses current ownership and refuses ambiguous, missing and generated targets", async () => {
  const answers: Record<string, unknown> = {
    get_states: [
      { entity_id: "automation.hall", attributes: { id: "hall_key" } },
      { entity_id: "script.hall" },
    ],
    "spook/editor/ownership": [
      { entity_id: "automation.hall", ownership: "file" },
      { entity_id: "script.hall", ownership: "managed" },
    ],
    "lovelace/dashboards/list": [
      { mode: "yaml", url_path: "porch" },
      { mode: "storage", url_path: "rooms" },
      { mode: "storage", url_path: "map" },
    ],
    "spook/editor/dashboard_sources": { rooms: "stored", map: "generated" },
  };
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    client: {
      result: {
        capabilities: [
          "editor.ownership",
          "automation.open",
          "script.open",
          "dashboard.open",
          "dashboard.sources",
        ],
      },
      async request(type: string) {
        assert.ok(type in answers);
        return answers[type];
      },
    },
  } as unknown as Remote;
  const script = { kind: "script", id: "script.hall" } as const;
  assert.deepEqual(
    (
      await repairSelection(remote, {
        kind: "automation",
        id: "automation.hall",
      })
    )?.file,
    { key: "hall_key" },
  );
  assert.deepEqual((await repairSelection(remote, script))?.ref, script);
  assert.equal((await repairSelection(remote, script))?.file, undefined);
  const dashboard = (id: string) =>
    repairSelection(remote, { kind: "dashboard", id });
  assert.ok((await dashboard("porch"))?.file);
  assert.equal((await dashboard("rooms"))?.ref.id, "rooms");
  assert.equal(await dashboard("map"), undefined);
  assert.equal(await dashboard("gone"), undefined);
  answers["spook/editor/ownership"] = [];
  assert.equal(await repairSelection(remote, script), undefined);
  answers["lovelace/dashboards/list"] = [
    { mode: "yaml", url_path: "rooms" },
    { mode: "storage", url_path: "rooms" },
  ];
  assert.equal(await dashboard("rooms"), undefined);
});
