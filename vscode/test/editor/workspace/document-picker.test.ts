import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import { documentChoices } from "../../../src/editor/workspace/document-picker.ts";

const all = [
  "automation.open",
  "script.open",
  "dashboard.open",
  "automation.save",
  "automation.create",
];
function fixture(capabilities = all, failDashboard = false) {
  const calls: string[] = [];
  const remote = {
    client: {
      result: { capabilities },
      async request(type: string) {
        calls.push(type);
        if (type === "get_states")
          return [
            {
              entity_id: "automation.hall",
              state: "off",
              attributes: { friendly_name: "Hall" },
            },
            {
              entity_id: "script.hall",
              state: "on",
              attributes: { friendly_name: "Hall" },
            },
            { entity_id: "light.hall", state: "on" },
          ];
        if (failDashboard) throw new Error("offline");
        return [
          { mode: "storage", url_path: "alpha-view", title: "Alpha" },
          { mode: "yaml", url_path: "yaml-view" },
        ];
      },
    },
  } as unknown as Remote;
  return { calls, remote };
}

test("unified search reads states once, distinguishes duplicate names and sorts creation last", async () => {
  const { remote, calls } = fixture();
  const { items, missing } = await documentChoices(remote);
  assert.deepEqual(calls, ["get_states", "lovelace/dashboards/list"]);
  assert.deepEqual(missing, []);
  assert.deepEqual(
    items.map((item) => item.description),
    [
      "Dashboard · alpha-view",
      "Automation · automation.hall · Disabled",
      "Script · script.hall · Running",
      "",
    ],
  );
  assert.deepEqual(
    items.map((item) => item.id),
    ["alpha-view", "automation.hall", "script.hall", undefined],
  );
  assert.equal(items.at(-1)?.documentKind, "automation");
});

test("only request and offer supported kinds", async () => {
  const { remote, calls } = fixture(["dashboard.open"]);
  assert.deepEqual(
    (await documentChoices(remote)).items.map((item) => item.id),
    ["alpha-view"],
  );
  await assert.rejects(documentChoices(remote, "script"), /Update Spook/);
  assert.deepEqual(calls, ["lovelace/dashboards/list"]);
});

test("single kind skips other sources and partial outages keep available results", async () => {
  const { remote, calls } = fixture(all, true);
  assert.deepEqual(
    (await documentChoices(remote, "script")).items.map((item) => item.id),
    ["script.hall"],
  );
  assert.deepEqual(calls, ["get_states"]);
  const { items, missing } = await documentChoices(remote);
  assert.deepEqual(missing, ["dashboards"]);
  assert.deepEqual(
    items.map((item) => item.id),
    ["automation.hall", "script.hall", undefined],
  );
});

test("category names are searchable without changing IDs or loading metadata for scripts", async () => {
  const { remote } = fixture([...all, "automation.categories"]);
  const request = remote.client.request;
  let requests = 0;
  remote.client.request = async <T>(type: string) => {
    if (type !== "spook/editor/automation_categories") return request<T>(type);
    requests++;
    return [
      {
        entity_id: "automation.hall",
        category_id: "abc",
        name: "Evening lights",
      },
      { entity_id: "script.hall", category_id: "abc", name: "Wrong scope" },
    ] as T;
  };
  const { items } = await documentChoices(remote);
  assert.equal(
    items.find((i) => i.id === "automation.hall")?.description,
    "Automation · Evening lights · automation.hall · Disabled",
  );
  assert.equal(
    items.find((i) => i.id === "script.hall")?.description,
    "Script · script.hall · Running",
  );
  await documentChoices(remote, "script");
  assert.equal(requests, 1);
});
