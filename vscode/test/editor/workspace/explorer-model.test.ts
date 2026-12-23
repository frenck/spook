import assert from "node:assert/strict";
import test from "node:test";
import { useDutch } from "../../dutch.ts";
import type { Remote } from "../../../src/connection/session.ts";
import {
  affectsCategories,
  affectsExplorer,
  subscribeExplorerStates,
  explorerFolders,
  filterExplorer,
  pinnedFiles,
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
              attributes: {
                friendly_name: "Evening",
                icon: "custom:hall",
                id: "123",
              },
            },
            {
              entity_id: "automation.a",
              state: "unavailable",
              attributes: { friendly_name: "Alarm" },
            },
          ];
        if (offline) throw new Error("offline");
        return [
          {
            mode: "storage",
            url_path: "my-dash",
            title: "Control",
            icon: "mdi:lamp",
          },
        ];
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
      ["Evening", "hall.yaml", "Off"],
      ["Evening", "script.hall.yaml", "Running"],
      ["Control", "dashboard.my-dash.yaml", undefined],
    ],
  );
  assert.deepEqual(
    files.map((f) => f.icon),
    ["mdi:robot-confused", "custom:hall", "mdi:script-text-play", "mdi:lamp"],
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
  assert.ok(
    changed("automation.hall", before, {
      ...before,
      attributes: { ...before.attributes, icon: "mdi:lamp" },
    }),
  );
  assert.ok(changed("script.hall", before, null));
  assert.ok(changed("script.hall", before, { ...before, state: "off" }));
  assert.ok(
    changed("script.hall", before, {
      ...before,
      attributes: { friendly_name: "Home" },
    }),
  );
});

test("group only listed automations and scripts and preserve filenames, status and total counts", async () => {
  const lighting = { id: "lighting", name: "Lighting" };
  const [automations, scripts] = await explorerFolders(
    fixture(),
    new Map([
      ["automation.hall", lighting],
      ["automation.deleted", { id: "unused", name: "Unused" }],
      ["script.hall", lighting],
    ]),
  );
  assert.equal(automations.count, 2);
  assert.deepEqual(
    automations.children.map((file) => file.filename),
    ["a.yaml"],
  );
  assert.deepEqual(
    automations.categories.map((group) => group.label),
    ["Lighting"],
  );
  const [hall] = automations.categories[0].children;
  assert.equal(hall.filename, "hall.yaml");
  assert.equal(hall.status, "Off");
  assert.deepEqual(hall.ref, { kind: "automation", id: "automation.hall" });
  assert.equal(scripts.count, 1);
  assert.equal(scripts.children.length, 0);
  assert.equal(automations.categories[0].scope, "automation");
  assert.equal(scripts.categories[0].scope, "script");
  assert.equal(scripts.categories[0].children[0].filename, "script.hall.yaml");
});

test("sort categories by label with stable IDs, grouping by ID even with duplicate labels", async () => {
  const categories = new Map([
    ["automation.hall", { id: "a", name: "Zebra" }],
    ["automation.a", { id: "b", name: "Alpha" }],
  ]);
  const groups = async () =>
    (await explorerFolders(fixture(), categories))[0].categories;
  assert.deepEqual(
    (await groups()).map((c) => c.id),
    ["b", "a"],
  );
  categories.set("automation.hall", { id: "a", name: "Alpha" });
  assert.deepEqual(
    (await groups()).map((c) => c.id),
    ["a", "b"],
  );
  categories.set("automation.hall", { id: "b", name: "Alpha" });
  const merged = await groups();
  assert.equal(merged.length, 1);
  assert.deepEqual(
    merged[0].children.map((file) => file.label),
    ["Alarm", "Evening"],
  );
});

test("invalidate categories for automation and script registry changes only", () => {
  const category = (scope: string) =>
    affectsCategories("category_registry_updated", { data: { scope } });
  const entity = (entity_id: string) =>
    affectsCategories("entity_registry_updated", { data: { entity_id } });
  assert.ok(category("automation"));
  assert.ok(category("script"));
  assert.ok(!category("scene"));
  assert.ok(entity("script.hall"));
  assert.ok(
    affectsCategories("entity_registry_updated", {
      data: { old_entity_id: "script.previous" },
    }),
  );
  assert.ok(entity("automation.hall"));
  assert.ok(!entity("light.hall"));
  assert.ok(!affectsCategories("entity_registry_updated", null));
});

test("an automation-only Explorer uses the configured trace key, never the entity ID", async () => {
  const folders = await explorerFolders(fixture(), undefined, "automation");
  assert.equal(folders.length, 1);
  assert.deepEqual(
    folders[0].children.map((file) => file.traceKey),
    [undefined, "123"],
  );
});

test("filter across category, label, name, status, filename and entity ID without changing the catalog", async () => {
  const lighting = { id: "light_group", name: "Lighting" };
  const roots = await explorerFolders(
    fixture(),
    new Map([
      ["automation.hall", lighting],
      ["automation.a", lighting],
      ["script.hall", lighting],
    ]),
  );
  const file = roots[0].categories[0].children[1];
  file.labels = ["Downstairs hall"];
  const matches = filterExplorer(
    roots,
    " LIGHTING  Evening downstairs automation.hall off hall.yaml ",
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].count, 1);
  assert.equal(matches[0].categories[0].children[0], file);
  assert.equal(matches[0].categories[0].children.length, 1);
  assert.equal(roots[0].count, 2);
  assert.equal(roots[0].categories[0].children.length, 2);
  assert.equal(filterExplorer(roots, "  "), roots);
  assert.equal(
    filterExplorer(roots, "my-dash.yaml")[0].children[0].label,
    "Control",
  );
  assert.deepEqual(
    filterExplorer(roots, "Lighting Running").map((row) => row.kind),
    ["script"],
  );
  assert.deepEqual(filterExplorer(roots, "not found"), []);
  assert.equal(
    filterExplorer(await explorerFolders(fixture(true)), "missing")[0]
      .unavailable,
    true,
  );
});

test("show empty categories only under their own root, without duplicating assigned ones", async () => {
  const [automations, scripts, dashboards] = await explorerFolders(
    fixture(),
    new Map([["automation.hall", { id: "a", name: "Hall" }]]),
    undefined,
    {
      automation: [
        { id: "a", name: "Hall", icon: "custom:lamp" },
        { id: "b", name: "Empty", icon: "mdi:folder" },
      ],
      script: [{ id: "a", name: "Routines" }],
    },
  );
  assert.deepEqual(
    automations.categories.map((c) => [c.label, c.icon, c.children.length]),
    [
      ["Empty", "mdi:folder", 0],
      ["Hall", "custom:lamp", 1],
    ],
  );
  assert.deepEqual(
    scripts.categories.map((c) => [c.label, c.icon, c.children.length]),
    [["Routines", undefined, 0]],
  );
  assert.deepEqual(dashboards.categories, []);
});

test("pins reuse matching file nodes in pin order across roots and categories", async () => {
  const roots = await explorerFolders(
    fixture(),
    new Map([["automation.hall", { id: "lighting", name: "Lighting" }]]),
  );
  const automation = roots[0].categories[0].children[0];
  const script = roots[1].children[0];
  const dashboard = roots[2].children[0];
  const pins = [
    dashboard.ref,
    script.ref,
    { ...dashboard.ref },
    automation.ref,
  ];
  const files = pinnedFiles(roots, pins);
  assert.equal(files.length, 3);
  assert.equal(files[0], dashboard);
  assert.equal(files[1], script);
  assert.equal(files[2], automation);
  const filtered = pinnedFiles(filterExplorer(roots, "Lighting"), pins);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0], automation);
  assert.deepEqual(pinnedFiles(roots, []), []);
});

test("pins retain unavailable entities but skip missing files, mismatched kinds and unavailable roots", async () => {
  const roots = await explorerFolders(fixture());
  roots[2].unavailable = true;
  assert.deepEqual(
    pinnedFiles(roots, [
      { kind: "script", id: "script.missing" },
      { kind: "automation", id: "automation.a" },
      { kind: "dashboard", id: "script.hall" },
      { kind: "script", id: "script.Hall" },
      { kind: "dashboard", id: "my-dash" },
    ]).map((file) => file.ref.id),
    ["automation.a"],
  );
});

test("filter document changes at the home and ignore initial and irrelevant packets", async () => {
  let receive!: (event: unknown) => void;
  let count = 0;
  let active = true;
  const remote = {
    client: {
      async subscribe(type: string, fields: unknown, listener: typeof receive) {
        assert.equal(type, "subscribe_entities");
        assert.deepEqual(fields, {
          include: { domains: ["automation", "script", "scene"] },
        });
        receive = listener;
        return () => {};
      },
    },
  } as unknown as Remote;
  const heard: unknown[] = [];
  await subscribeExplorerStates(
    remote,
    () => active,
    () => count++,
    (states) => heard.push(...states),
  );
  receive({ a: { "automation.hall": {} } });
  receive({ c: { "scene.hall": { "+": { s: "today" } } } });
  receive({ c: { "script.hall": { "+": { a: { current: 1 } } } } });
  receive({ r: ["sensor.unrelated"] });
  assert.equal(count, 0);
  assert.deepEqual(heard.splice(0), [["script.hall", { busy: true }]]);
  receive({ a: { "scene.hall": {} } });
  receive({ r: ["script.hall"] });
  receive({ c: { "automation.hall": { "+": { s: "off" } } } });
  receive({
    c: { "automation.hall": { "+": { a: { last_triggered: "now" } } } },
  });
  assert.deepEqual(heard, [
    ["automation.hall", { state: "off" }],
    ["automation.hall", { ran: "now" }],
  ]);
  receive({
    c: { "scene.hall": { "+": { a: { friendly_name: "Evening" } } } },
  });
  receive({ c: { "script.hall": { "-": { a: ["icon"] } } } });
  receive({ c: { "scene.hall": { "-": { a: ["friendly_name"] } } } });
  receive({
    c: {
      "sensor.other": {},
      "script.hall": { "+": { a: { icon: "mdi:lamp" } } },
    },
  });
  assert.equal(count, 6);
  active = false;
  receive({ r: ["automation.hall"] });
  assert.equal(count, 6);
});

test("only fall back to state events for unsupported filters on an active view", async () => {
  for (const [active, code, expected] of [
    [true, "error", 1],
    [true, "unknown_command", 1],
    [false, "error", 0],
    [true, "unauthorized", 0],
    [true, "disconnected", 0],
  ] as const) {
    let count = 0;
    const remote = {
      client: {
        async subscribe(
          type: string,
          fields: unknown,
          listener: (event: unknown) => void,
        ) {
          if (type === "subscribe_entities")
            throw Object.assign(new Error(), { code });
          assert.equal(type, "subscribe_events");
          assert.deepEqual(fields, { event_type: "state_changed" });
          listener({ data: { entity_id: "script.hall", new_state: null } });
          return () => {};
        },
      },
    } as unknown as Remote;
    await subscribeExplorerStates(
      remote,
      () => active,
      () => count++,
      () => assert.fail(),
    );
    assert.equal(count, expected);
  }
});

test("Dutch statuses are searchable without changing Explorer icons", async (context) => {
  useDutch(context);
  const roots = await explorerFolders(fixture());
  assert.deepEqual(
    roots.flatMap((root) =>
      root.children.map((item) => [item.ref.id, item.fallback, item.status]),
    ),
    [
      ["automation.a", "warning", "Niet beschikbaar"],
      ["automation.hall", "circle-slash", "Uit"],
      ["script.hall", "play-circle", "Actief"],
      ["my-dash", "dashboard", undefined],
    ],
  );
  assert.deepEqual(
    filterExplorer(roots, "uit").flatMap((root) =>
      root.children.map((item) => item.ref.id),
    ),
    ["automation.hall"],
  );
});
