import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import {
  createDocument,
  dashboardPath,
  newConfig,
  suggestedPath,
} from "../../../src/editor/drafts/create.ts";

function fixture(kind: string, ...results: unknown[]) {
  const calls: unknown[] = [];
  const remote = {
    client: {
      result: {
        capabilities: ["open", "create", "save"].map(
          (action) => kind + "." + action,
        ),
      },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        return results.shift();
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

test("blank templates do not run any actions", () => {
  assert.deepEqual(newConfig("automation", "Light"), {
    alias: "Light",
    description: "",
    triggers: [],
    conditions: [],
    actions: [],
    mode: "single",
  });
  assert.deepEqual(newConfig("script", "Light").sequence, []);
  assert.deepEqual(newConfig("dashboard", "Light").views, [
    { title: "Home", cards: [] },
  ]);
});

test("copies preserve the draft and override an enabled automation, including blueprints", () => {
  const source = {
    alias: "Original",
    use_blueprint: { path: "example.yaml" },
    initial_state: true,
  };
  const copy = newConfig("automation", "Copy", source);
  assert.deepEqual(copy, { ...source, alias: "Copy", initial_state: false });
  assert.equal(source.initial_state, true);
  assert.equal(source.alias, "Original");
  assert.deepEqual(newConfig("script", "Copy", { sequence: [] }), {
    alias: "Copy",
    sequence: [],
  });
});

// A home that spells a title out, and has these pages already.
function spells(result: unknown, panels: unknown = {}) {
  const asked: unknown[] = [];
  const client = {
    async request(type: string) {
      assert.equal(type, "get_panels");
      if (panels instanceof Error) throw panels;
      return panels;
    },
    async subscribe(
      type: string,
      { variables }: { variables: { title: string } },
      listener: (event: unknown) => void,
    ) {
      assert.equal(type, "render_template");
      asked.push(variables.title);
      if (result instanceof Error) throw result;
      if (result !== undefined) listener({ result });
      return async () => {};
    },
  };
  return { remote: { client } as unknown as Remote, asked };
}

test("a dashboard title in any alphabet gets a path somebody can read", async () => {
  for (const [title, answer, path] of [
    ["リビング", "ribingu", "dashboard-ribingu"],
    ["客厅", "ke-ting", "ke-ting"],
    ["Кухня", "kukhnia", "dashboard-kukhnia"],
    // Home Assistant reads what looks like a number as one.
    ["Ⅻ以降", 12, "dashboard-12"],
  ] as const) {
    const { remote, asked } = spells(answer);
    assert.equal(await suggestedPath(remote, title), path);
    assert.deepEqual(asked, [title]);
  }
});

test("a dashboard title that needs no help does not ask for it", async () => {
  for (const [title, path] of [
    ["Café & kitchen", "cafe-kitchen"],
    ["Wall 2", "wall-2"],
    ["🎉", "new-dashboard"],
    ["🎉 Party", "dashboard-party"],
  ]) {
    const { remote, asked } = spells("nothing-asked");
    assert.equal(await suggestedPath(remote, title), path);
    assert.deepEqual(asked, []);
  }
});

test("a path that is taken gets a number", async () => {
  const taken = { "dashboard-ribingu": {}, "dashboard-ribingu-2": {}, map: {} };
  const { remote } = spells("ribingu", taken);
  assert.equal(await suggestedPath(remote, "リビング"), "dashboard-ribingu-3");
});

test("without an answer of the home the path is what it was", async (t) => {
  for (const wrong of [new Error("old"), "unknown", "not a path"]) {
    const { remote } = spells(wrong, new Error("no"));
    assert.equal(await suggestedPath(remote, "Кухня 2"), "dashboard-2");
    assert.equal(await suggestedPath(remote, "Кухня"), "new-dashboard");
  }

  // A home that says nothing at all does not keep anybody waiting.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = spells(undefined, new Promise(() => {}));
  const path = suggestedPath(remote, "Кухня 2");
  t.mock.timers.tick(3000);
  assert.equal(await path, "dashboard-2");
});

test("dashboard creation keeps the editable path separate from its YAML", async () => {
  assert.equal(dashboardPath("Café & kitchen"), "cafe-kitchen");
  assert.equal(dashboardPath("Café"), "dashboard-cafe");
  const config = { views: [{ title: "Home" }], custom: true };
  const { remote, calls } = fixture("dashboard", { key: "new-view", config });
  await assert.rejects(
    createDocument(remote, "dashboard", "New", config, "invalid"),
    /hyphen/,
  );
  const result = await createDocument(
    remote,
    "dashboard",
    "New",
    config,
    "new-view",
  );
  assert.deepEqual(calls, [
    [
      "spook/editor/create_dashboard",
      { url_path: "new-view", title: "New", config },
    ],
  ]);
  assert.deepEqual(result.ref, { kind: "dashboard", id: "new-view" });
});

test("only open the registered entity if its storage key matches", async () => {
  const created = { key: "123", entity_id: "automation.test_2", loaded: true };
  const { remote, calls } = fixture(
    "automation",
    created,
    { key: "123" },
    created,
    { key: "other" },
  );
  const config = newConfig("automation", "Test");
  const result = await createDocument(remote, "automation", "Test", config);
  assert.deepEqual(result.ref, { kind: "automation", id: "automation.test_2" });
  assert.deepEqual(calls, [
    ["spook/editor/create_automation", { config }],
    ["spook/editor/open_automation", { entity_id: "automation.test_2" }],
  ]);
  await assert.rejects(
    createDocument(remote, "automation", "Test", config),
    /could not reopen/,
  );
});

test("a failed reload never repeats the write, and older integrations receive none", async () => {
  const { remote, calls } = fixture("script", {
    loaded: false,
    entity_id: null,
  });
  await assert.rejects(
    createDocument(remote, "automation", "Test", {}),
    /newer Spook/,
  );
  await assert.rejects(createDocument(remote, "script", "Test", {}), /Created/);
  assert.equal(calls.length, 1);
});

test("a newly created entity edited by someone else is never adopted as our baseline", async () => {
  const { remote } = fixture(
    "automation",
    { loaded: true, key: "42", entity_id: "automation.hall", revision: "one" },
    { key: "42", revision: "two" },
  );
  await assert.rejects(
    createDocument(remote, "automation", "Hall", {}),
    /changed before opening/,
  );
});
