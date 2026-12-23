import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  documentChoices,
  noneFound,
} from "../../../src/editor/workspace/document-picker.ts";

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
      "Automation · automation.hall · Off",
      "Script · script.hall · Running",
      "Dashboard · yaml-view",
      "",
    ],
  );
  assert.deepEqual(
    items.map((item) => item.id),
    ["alpha-view", "automation.hall", "script.hall", "yaml-view", undefined],
  );
  assert.equal(items.at(-1)?.documentKind, "automation");
  assert.equal(
    items.at(-1)?.detail,
    "New draft · Save to create in Home Assistant · Auto Save stays local",
  );
});

test("only request and offer supported kinds", async () => {
  const { remote, calls } = fixture(["dashboard.open"]);
  assert.deepEqual(
    (await documentChoices(remote)).items.map((item) => item.id),
    ["alpha-view", "yaml-view"],
  );
  await assert.rejects(documentChoices(remote, "script"), /newer Spook/);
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

function dashboardFixture(sources: unknown) {
  const { remote } = fixture([...all, "dashboard.sources", "dashboard.save"]);
  const request = remote.client.request;
  const lookups: unknown[] = [];
  remote.client.request = async <T>(type: string, data = {}) => {
    if (type !== "spook/editor/dashboard_sources") return request<T>(type);
    lookups.push(data);
    if (sources instanceof Error) throw sources;
    return sources as T;
  };
  return { remote, lookups };
}

test("dashboard sources distinguish generated content, stored strategies and editable views while YAML stays file-backed", async () => {
  for (const source of ["generated", "strategy", "stored"]) {
    const { remote, lookups } = dashboardFixture({
      "alpha-view": source,
      "yaml-view": "generated",
    });
    const { items } = await documentChoices(remote, "dashboard");
    assert.deepEqual(lookups, [{}]);
    const alpha = items.find((item) => item.id === "alpha-view")!;
    assert.equal(alpha.generated, source === "generated" ? true : undefined);
    assert.equal(alpha.file, undefined);
    if (source === "generated") assert.match(alpha.detail!, /Generated/);
    if (source === "strategy")
      assert.equal(
        alpha.detail,
        "Stored strategy · Generated views · Edit settings · Save to Home Assistant · Auto Save stays local",
      );
    if (source === "stored")
      assert.equal(
        alpha.detail,
        "Managed · Save to Home Assistant · Auto Save stays local",
      );
    const yaml = items.find((item) => item.id === "yaml-view")!;
    assert.ok(yaml.file);
    assert.equal(
      yaml.detail,
      "YAML file · Requires a linked source · Save writes to file",
    );
    assert.equal(yaml.generated, undefined);
  }
});

test("read-only strategies and unverified dashboards never promise a save to Home Assistant", async () => {
  for (const source of ["strategy", "unknown"]) {
    const { remote } = dashboardFixture({ "alpha-view": source });
    if (source === "strategy")
      remote.client.result.capabilities = [
        "dashboard.open",
        "dashboard.sources",
      ];
    const { items } = await documentChoices(remote, "dashboard");
    const row = items.find((item) => item.id === "alpha-view")!;
    assert.match(
      row.detail!,
      source === "strategy" ? /Read only/ : /unverified/,
    );
    assert.doesNotMatch(row.detail!, /Save to Home Assistant/);
  }
});

test("unknown and unavailable dashboard sources keep unverified choices in unified search", async () => {
  for (const sources of [
    {},
    { "alpha-view": "future" },
    new Error("offline"),
  ]) {
    const { remote, lookups } = dashboardFixture(sources);
    const { items } = await documentChoices(remote);
    assert.deepEqual(lookups, [{}]);
    const alpha = items.find((item) => item.id === "alpha-view")!;
    assert.match(alpha.detail!, /unverified/i);
    assert.equal(alpha.generated, undefined);
    assert.ok(items.find((item) => item.id === "yaml-view")?.file);
  }
});

test("targeted script and automation pickers skip dashboard source lookups", async () => {
  const { remote, lookups } = dashboardFixture({});
  await documentChoices(remote, "script");
  await documentChoices(remote, "automation");
  assert.deepEqual(lookups, []);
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
    "Automation · Evening lights · automation.hall · Off",
  );
  assert.equal(
    items.find((i) => i.id === "script.hall")?.description,
    "Script · script.hall · Running",
  );
  await documentChoices(remote, "script");
  assert.equal(requests, 1);
});

test("script and automation categories use a shared snapshot when supported", async () => {
  const { remote } = fixture([
    ...all,
    "editor.categories",
    "automation.categories",
  ]);
  const request = remote.client.request;
  let requests = 0;
  remote.client.request = async <T>(type: string) => {
    assert.notEqual(type, "spook/editor/automation_categories");
    if (type !== "spook/editor/document_categories") return request<T>(type);
    requests++;
    return [
      { entity_id: "automation.hall", category_id: "abc", name: "Lighting" },
      { entity_id: "script.hall", category_id: "def", name: "Scenes" },
    ] as T;
  };
  const { items } = await documentChoices(remote);
  assert.equal(requests, 1);
  assert.equal(
    items.find((i) => i.id === "automation.hall")?.description,
    "Automation · Lighting · automation.hall · Off",
  );
  assert.equal(
    items.find((i) => i.id === "script.hall")?.description,
    "Script · Scenes · script.hall · Running",
  );
  const scripts = await documentChoices(remote, "script");
  assert.equal(
    scripts.items[0].description,
    "Script · Scenes · script.hall · Running",
  );
  await documentChoices(remote, "dashboard");
  assert.equal(requests, 2);
});

test("recent documents come first, using current metadata and sorted remaining choices", async () => {
  const { remote } = fixture();
  const { items } = await documentChoices(remote, undefined, [
    { kind: "dashboard", id: "removed" },
    { kind: "script", id: "script.hall" },
    { kind: "script", id: "script.hall" },
    { kind: "automation", id: "automation.renamed" },
  ]);
  assert.deepEqual(
    items.map((item) => item.id),
    ["script.hall", "alpha-view", "automation.hall", "yaml-view", undefined],
  );
  assert.equal(
    items[0].description,
    "Script · script.hall · Running · $(history) Recent",
  );
  assert.equal(items[1].description, "Dashboard · alpha-view");
});

test("targeted opens only promote recent items of the chosen kind", async () => {
  const { remote } = fixture();
  remote.client.request = async <T>() =>
    ["a", "b", "c", "d"].map((id) => ({ entity_id: "automation." + id })) as T;
  const { items } = await documentChoices(remote, "automation", [
    { kind: "script", id: "script.hall" },
    { kind: "automation", id: "automation.d" },
    { kind: "automation", id: "automation.b" },
  ]);
  assert.deepEqual(
    items.map((item) => item.id),
    ["automation.d", "automation.b", "automation.a", "automation.c", undefined],
  );
  assert.equal(
    items.filter((item) => item.description.includes("Recent")).length,
    2,
  );
});

test("route YAML by original key and distinguish blueprint instances from their sources", async () => {
  const { remote } = fixture([...all, "editor.ownership"]);
  const request = remote.client.request;
  remote.client.request = async <T>(type: string) =>
    type === "spook/editor/ownership"
      ? ([
          {
            entity_id: "automation.hall",
            ownership: "managed",
            blueprint_path: "home/night.yaml",
          },
          {
            entity_id: "script.hall",
            ownership: "file",
            script_key: "original",
          },
        ] as T)
      : request<T>(type);
  const { items } = await documentChoices(remote);
  const byId = (id: string) => items.find((i) => i.id === id)!;
  assert.equal(
    byId("automation.hall").detail,
    "Managed · Save to Home Assistant · Auto Save stays local · Blueprint · home/night.yaml",
  );
  assert.equal(byId("automation.hall").file, undefined);
  assert.deepEqual(byId("script.hall").file, { key: "original" });
  assert.equal(
    byId("script.hall").detail,
    "YAML file · Requires a linked source · Save writes to file",
  );
  assert.ok(byId("yaml-view").file);
  assert.equal(byId("alpha-view").detail, "Managed · Read only");
  const { explorerFolders } =
    await import("../../../src/editor/workspace/explorer-model.ts");
  assert.deepEqual(
    (await explorerFolders(remote)).map((f) => f.count),
    [1, 0, 1],
  );
});

test("incomplete or contradictory ownership never redirects to a guessed file", async () => {
  const { remote } = fixture([...all, "editor.ownership"]);
  const request = remote.client.request;
  remote.client.request = async <T>(type: string) =>
    type === "spook/editor/ownership"
      ? ([
          { entity_id: "automation.hall", ownership: "managed" },
          { entity_id: "automation.hall", ownership: "file" },
          { entity_id: "script.hall", ownership: "other" },
        ] as T)
      : request<T>(type);
  assert.ok(
    (await documentChoices(remote, "automation")).items.every(
      (item) => !item.id || (!item.file && !item.detail),
    ),
  );
  remote.client.request = async <T>(type: string) => {
    if (type === "spook/editor/ownership") throw Error("offline");
    return request<T>(type);
  };
  assert.equal(
    (await documentChoices(remote, "script")).items[0].id,
    "script.hall",
  );
});

test("pins precede recent choices once, in pin order and within the selected kind", async () => {
  const { remote } = fixture();
  const script = { kind: "script", id: "script.hall" } as const;
  const dashboard = { kind: "dashboard", id: "alpha-view" } as const;
  const recent = [
    { kind: "automation", id: "automation.hall" },
    script,
  ] as const;
  const pins = [
    script,
    dashboard,
    script,
    { kind: "automation", id: "automation.gone" },
  ] as const;
  const { items } = await documentChoices(remote, undefined, recent, pins);
  assert.deepEqual(
    items.map((item) => item.description),
    [
      "Script · script.hall · Running · $(pinned) Pinned",
      "Dashboard · alpha-view · $(pinned) Pinned",
      "Automation · automation.hall · Off · $(history) Recent",
      "Dashboard · yaml-view",
      "",
    ],
  );
  const scripts = await documentChoices(remote, "script", recent, pins);
  assert.deepEqual(scripts.items, [items[0]]);
});

test("pins for documents now owned by YAML files leave normal file choices in place", async () => {
  const { remote } = fixture([...all, "editor.ownership"]);
  const request = remote.client.request;
  remote.client.request = async <T>(type: string) =>
    type === "spook/editor/ownership"
      ? ([
          {
            entity_id: "script.hall",
            ownership: "file",
            script_key: "original",
          },
        ] as T)
      : request<T>(type);
  const { items } = await documentChoices(
    remote,
    undefined,
    [],
    [
      { kind: "script", id: "script.hall" },
      { kind: "dashboard", id: "yaml-view" },
    ],
  );
  assert.deepEqual(
    items.map((item) => item.id),
    ["alpha-view", "automation.hall", "script.hall", "yaml-view", undefined],
  );
  assert.ok(items.every((item) => !item.description.includes("Pinned")));
  assert.deepEqual(items[2].file, { key: "original" });
});

test("an empty answer names the kind that was asked for", () => {
  assert.equal(noneFound("scene", "House"), "No scenes found in House.");
  assert.equal(
    noneFound("dashboard", "House"),
    "No dashboards found in House.",
  );
  assert.equal(noneFound(undefined, "House"), "No items found in House.");
});

test("the picker translates ownership and missing documents without changing Explorer's kind identifiers", async () => {
  const { initializeTranslations } = await import("../../../src/i18n.ts");
  const { documentCatalog } =
    await import("../../../src/editor/workspace/document-picker.ts");
  const labels: Record<string, string> = {
    dashboards: "overzichten",
    "Managed · Read only": "Beheerd · Alleen-lezen",
    "YAML file · Requires a linked source · Save writes to file":
      "YAML-bestand · Gekoppelde bron vereist · Opslaan schrijft naar bestand",
  };
  initializeTranslations("nl", {
    t: (key: string) => labels[key] ?? key,
  } as Parameters<typeof initializeTranslations>[1]);
  const { remote } = fixture(["dashboard.open"]);
  const { items } = await documentChoices(remote);
  assert.deepEqual(
    items.map((item) => item.detail),
    [
      "Beheerd · Alleen-lezen",
      "YAML-bestand · Gekoppelde bron vereist · Opslaan schrijft naar bestand",
    ],
  );
  const offline = fixture(all, true).remote;
  assert.deepEqual((await documentChoices(offline)).missing, ["overzichten"]);
  assert.deepEqual((await documentCatalog(offline)).missing, ["dashboard"]);
});
