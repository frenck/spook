import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { Draft } from "../../../src/editor/drafts/draft.ts";
import { firstSave } from "../../../src/editor/drafts/first-save.ts";

const text =
  "alias: Test\ninitial_state: false\nuse_blueprint:\n  path: hall.yaml\n  input:\n    lamp: light.hall\n";
function setup(error?: string) {
  const home = "https://home.test";
  const draft = new Draft(
    home,
    { kind: "automation", id: "New automation" },
    { key: "new:1", snapshot: { revision: "", text } },
  );
  const events: string[] = [];
  const remote = {
    home,
    address: home,
    client: {
      result: {
        capabilities: [
          "automation.create",
          "automation.open",
          "automation.save",
        ],
      },
      async request(type: string) {
        events.push(type);
        if (type === "blueprint/list")
          return {
            "hall.yaml": {
              metadata: {
                name: "Hall",
                domain: "automation",
                input: { lamp: { name: "Light" } },
              },
            },
          };
        if (type === "spook/editor/create_automation") {
          if (error) throw Object.assign(new Error(error), { code: error });
          return {
            revision: "saved",
            loaded: true,
            entity_id: "automation.test",
            key: "42",
          };
        }
        return { key: "42", revision: "saved" };
      },
    },
  } as unknown as Remote;
  const save = (current = () => true) =>
    firstSave({
      draft,
      remote,
      submitted: text,
      current,
      persist: async () => {
        events.push("persist " + draft.revision);
      },
    });
  return { remote, draft, events, save };
}
test("a first save records the attempt, creates once and opens the actual entity", async () => {
  const { events, save } = setup();
  assert.equal((await save())?.ref.id, "automation.test");
  await assert.rejects(save(), /already attempted/);
  assert.deepEqual(events, [
    "blueprint/list",
    "persist creating",
    "spook/editor/create_automation",
    "spook/editor/open_automation",
  ]);
});
test("a lost reply prevents a duplicate creation, a clear refusal can be corrected", async () => {
  for (const [error, revision] of [
    ["invalid_config", ""],
    ["create_conflict", ""],
    ["unauthorized", ""],
    ["not_editable", ""],
    ["storage_error", ""],
    // Never sent. A lost answer is an uncertain create.
    ["disconnected", ""],
    ["uncertain_create", "creating"],
    ["error", "creating"],
  ]) {
    const { draft, save } = setup(error);
    await assert.rejects(save(), new RegExp(error));
    assert.equal(draft.revision, revision, error);
    await assert.rejects(
      save(),
      revision ? /already attempted/ : new RegExp(error),
    );
  }
});
test("a dashboard can be there after an error that means no for the rest", async () => {
  for (const [error, revision] of [
    ["not_editable", "creating"],
    ["storage_error", "creating"],
    ["disconnected", ""],
  ]) {
    const { remote } = setup();
    remote.client.result.capabilities = ["create", "open", "save"].map(
      (verb) => "dashboard." + verb,
    );
    remote.client.request = async () => {
      throw Object.assign(new Error(error), { code: error });
    };
    const draft = new Draft(
      remote.home,
      { kind: "dashboard", id: "New dashboard" },
      { key: "new:4", snapshot: { text: "views: []", revision: "" } },
    );
    await assert.rejects(
      firstSave({
        draft,
        remote,
        submitted: "views: []",
        current: () => true,
        persist: async () => {},
        details: async () => ({ name: "Hall", path: "dashboard-hall" }),
      }),
      new RegExp(error),
    );
    assert.equal(draft.revision, revision, error);
  }
});
test("a changed home or draft during staging does not create anything", async () => {
  const { draft, events, save } = setup();
  let calls = 0;
  await assert.rejects(
    save(() => ++calls === 1),
    /changed/,
  );
  assert.equal(draft.revision, "");
  assert.deepEqual(events, ["blueprint/list", "persist creating", "persist "]);
});

test("ordinary creation preserves triggers and the chosen initial state without a blueprint lookup", async () => {
  for (const [kind, initial] of [
    ["automation", undefined],
    ["automation", true],
    ["automation", false],
    ["script", undefined],
  ] as const) {
    const { remote, events } = setup();
    remote.client.result.capabilities = ["create", "save", "open"].map(
      (verb) => kind + "." + verb,
    );
    const yaml =
      "alias: Hall\n" +
      (kind === "automation"
        ? (initial === undefined ? "" : `initial_state: ${initial}\n`) +
          "triggers:\n  - trigger: sun\n    event: sunset\nactions: []"
        : "sequence: []");
    const draft = new Draft(
      remote.home,
      { kind, id: "New " + kind },
      { key: "new:2", snapshot: { text: yaml, revision: "" } },
    );
    const calls: string[] = [];
    remote.client.request = async <T>(
      type: string,
      fields?: Record<string, unknown>,
    ) => {
      calls.push(type);
      if (type.endsWith("create_" + kind)) {
        assert.deepEqual(
          fields?.config,
          kind === "automation"
            ? {
                alias: "Hall",
                ...(initial === undefined ? {} : { initial_state: initial }),
                triggers: [{ trigger: "sun", event: "sunset" }],
                actions: [],
              }
            : { alias: "Hall", sequence: [] },
        );
        return {
          revision: "saved",
          entity_id: kind + ".hall",
          key: "42",
          loaded: true,
        } as T;
      }
      return { key: "42", revision: "saved" } as T;
    };
    const created = await firstSave({
      draft,
      remote,
      submitted: yaml,
      current: () => true,
      persist: async () => {},
    });
    assert.equal(created?.ref.id, kind + ".hall");
    assert.deepEqual(calls, [
      "spook/editor/create_" + kind,
      "spook/editor/open_" + kind,
    ]);
    assert.deepEqual(events, []);
  }
});

test("cancelled dashboard details and stale inputs leave no creation attempt", async () => {
  const { remote, events } = setup();
  remote.client.result.capabilities = [
    "dashboard.create",
    "dashboard.open",
    "dashboard.save",
  ];
  const text = "views: []";
  const draft = new Draft(
    remote.home,
    { kind: "dashboard", id: "New dashboard" },
    { key: "new:3", snapshot: { text, revision: "" } },
  );
  const save = (
    current: () => boolean,
    details?: { name: string; path: string },
  ) =>
    firstSave({
      draft,
      remote,
      submitted: text,
      current,
      persist: async () => {},
      details: async () => details,
    });
  assert.equal(await save(() => true), undefined);
  const choice = { name: "Hall", path: "dashboard-hall" };
  await assert.rejects(
    save(() => false, choice),
    /changed/,
  );
  assert.equal(draft.revision, "");
  assert.deepEqual(events, []);
  remote.client.request = async <T>(
    type: string,
    fields?: Record<string, unknown>,
  ) => {
    assert.equal(type, "spook/editor/create_dashboard");
    assert.deepEqual(fields, {
      title: "Hall",
      url_path: "dashboard-hall",
      config: { views: [] },
    });
    return {
      key: "dashboard-hall",
      config: fields?.config,
      revision: "saved",
    } as T;
  };
  assert.equal((await save(() => true, choice))?.ref.id, "dashboard-hall");
});

test("linked YAML changes during recovery storage clear the creation marker before retry", async () => {
  const { draft, remote, events } = setup();
  let dirty = false;
  let editDuringPersist = true;
  const save = () =>
    firstSave({
      draft,
      remote,
      submitted: text,
      current: () => true,
      persist: async () => {
        events.push("persist " + draft.revision);
        await Promise.resolve();
        if (editDuringPersist) dirty = true;
      },
      beforeWrite: (candidate) => {
        assert.equal(candidate, draft);
        if (dirty) throw new Error("Save automations.yaml first");
      },
    });
  await assert.rejects(save(), /Save automations.yaml first/);
  assert.deepEqual(draft.snapshot, { text, revision: "" });
  assert.deepEqual(events, ["blueprint/list", "persist creating", "persist "]);
  editDuringPersist = dirty = false;
  assert.equal((await save())?.ref.id, "automation.test");
  assert.deepEqual(events.slice(3), [
    "blueprint/list",
    "persist creating",
    "spook/editor/create_automation",
    "spook/editor/open_automation",
  ]);
});

test("first scene save requires a name and reopens the registered scene without activation", async () => {
  const { remote, events } = setup();
  remote.client.result.capabilities = [
    "scene.open",
    "scene.create",
    "scene.save",
  ];
  const yaml = 'name: "  Movie night  "\nentities:\n  light.hall: "off"\n';
  const draft = new Draft(
    remote.home,
    { kind: "scene", id: "New scene" },
    { key: "new:scene", snapshot: { text: yaml, revision: "" } },
  );
  const save = (submitted: string) =>
    firstSave({
      draft,
      remote,
      submitted,
      current: () => true,
      persist: async () => {
        events.push("persist " + draft.revision);
      },
    });
  await assert.rejects(save("name: '  '\nentities: {}"), /name/);
  assert.equal(events.length, 0);
  const config = { name: "Movie night", entities: { "light.hall": "off" } };
  const item = { key: "42", revision: "saved", config, ownership: "managed" };
  remote.client.request = async <T>(
    type: string,
    fields?: Record<string, unknown>,
  ) => {
    events.push(type);
    if (type === "spook/editor/create_scene") {
      assert.deepEqual(fields, { config });
      return {
        key: item.key,
        revision: item.revision,
        entity_id: "scene.movie_night_2",
        loaded: true,
      } as T;
    }
    assert.equal(type, "spook/editor/open_scene");
    assert.deepEqual(fields, { entity_id: "scene.movie_night_2" });
    return item as T;
  };
  assert.deepEqual(await save(yaml), {
    ref: { kind: "scene", id: "scene.movie_night_2" },
    item,
  });
  assert.deepEqual(events, [
    "persist creating",
    "spook/editor/create_scene",
    "spook/editor/open_scene",
  ]);
});
