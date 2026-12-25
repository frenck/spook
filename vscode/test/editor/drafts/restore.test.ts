import assert from "node:assert/strict";
import test from "node:test";

import {
  Draft,
  identity,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";
import {
  localDrafts,
  readSnapshot,
  restoreDraft,
  type TabAddress,
} from "../../../src/editor/drafts/restore.ts";

const address: TabAddress = {
  uri: "spook://tab",
  home: "https://one.example/",
  ref: { kind: "script", id: "script.hall" },
  key: "hall",
};
const id = await identity(address.home, address.ref.kind, address.key);
const item: ManagedDocument = {
  ownership: "managed",
  config: { alias: "Light" },
  revision: "A",
  key: "hall",
};

test("recover a staged draft immediately even if the home is offline", async () => {
  const snapshot = { revision: "old", text: "alias: Edited\n" };
  const draft = await restoreDraft(
    address,
    id,
    snapshot,
    { open: async () => assert.fail() },
    async () => assert.fail(),
  );
  assert.deepEqual(draft.snapshot, snapshot);
  assert.equal(draft.home, address.home);
  await assert.rejects(
    draft.publish(
      {
        open: async () => item,
        choose: async () => undefined,
        save: async () => assert.fail(),
      },
      snapshot.text,
    ),
    { code: "conflict" },
  );
});

const dashboardId = await identity(address.home, "dashboard", "my-home");
const dashboard: TabAddress = {
  uri: `spook://${dashboardId}/one.example/dashboards/my-home.yaml`,
  home: address.home,
  ref: { kind: "dashboard", id: "my-home" },
  key: "my-home",
};

test("restore staged dashboard YAML and its original offline", async () => {
  const snapshot = {
    revision: "A",
    base: "views: []\n",
    text: "views:\n  - title: Hall\n    cards:\n      - type: tile\n        entity: light.hall\n",
  };
  const draft = await restoreDraft(
    dashboard,
    dashboardId,
    snapshot,
    { open: async () => assert.fail("opened a staged dashboard") },
    async () => assert.fail("started a connection"),
  );
  assert.deepEqual(draft.ref, dashboard.ref);
  assert.equal(draft.key, dashboard.key);
  assert.deepEqual(draft.recovery, snapshot);
});

test("reload a clean dashboard by URL path after sign in", async () => {
  let ready = false;
  const draft = await restoreDraft(
    dashboard,
    dashboardId,
    undefined,
    {
      open: async (home, ref) => {
        assert.ok(ready);
        assert.equal(home, dashboard.home);
        assert.deepEqual(ref, dashboard.ref);
        return {
          ownership: "managed",
          key: dashboard.key,
          revision: "B",
          config: { views: [{ title: "Kitchen", cards: [] }] },
        };
      },
    },
    async () => {
      ready = true;
    },
  );
  assert.equal(draft.revision, "B");
  assert.equal(draft.text, "views:\n  - title: Kitchen\n    cards: []\n");
  assert.equal(draft.snapshot, undefined);
});

test("provisional tabs require a matching local snapshot and never contact the home", async () => {
  const pending = { ...address, key: "new:one" };
  const authority = await identity(pending.home, pending.ref.kind, pending.key);
  const api = { open: async () => assert.fail("opened a provisional ref") };
  const startup = async () => assert.fail("started a connection");
  const text = "alias: Lights";
  for (const revision of ["", "creating"]) {
    const snapshot = { text, revision };
    const draft = await restoreDraft(
      pending,
      authority,
      snapshot,
      api,
      startup,
    );
    assert.ok(draft.isNew);
    assert.deepEqual(draft.snapshot, snapshot);
  }
  for (const snapshot of [
    undefined,
    { text, revision: "registered" },
    { text, revision: "", base: text },
    {
      text,
      revision: "creating",
      base: text,
      previous: { text, revision: "old" },
    },
  ])
    await assert.rejects(
      restoreDraft(pending, authority, snapshot, api, startup),
      /no matching local recovery copy/,
    );
  await assert.rejects(
    restoreDraft(pending, id, { text, revision: "" }, api, startup),
    /does not match/,
  );
});

test("clean tabs wait for sign in and read fresh content from the original home", async () => {
  let ready = false;
  const draft = await restoreDraft(
    address,
    id,
    undefined,
    {
      open: async (home, ref) => {
        assert.ok(ready);
        assert.equal(home, address.home);
        assert.deepEqual(ref, address.ref);
        return item;
      },
    },
    async () => {
      ready = true;
    },
  );
  assert.equal(draft.snapshot, undefined);
  assert.equal(draft.text, "alias: Light\n");
});

test("never redirect a restored tab to another home or a reused entity ID", async () => {
  await assert.rejects(
    restoreDraft(
      { ...address, home: "https://other.example/" },
      id,
      undefined,
      { open: async () => assert.fail() },
    ),
    /does not match/,
  );
  await assert.rejects(
    restoreDraft(address, id, undefined, {
      open: async () => ({ ...item, key: "new" }),
    }),
    /replaced/,
  );
});

test("a clean reload failure keeps the previous revision only while the saved revision matches", async () => {
  const previous = { text: "alias: Before\n", revision: "before" };
  const text = "alias: Light\n";
  const snapshot = readSnapshot(
    JSON.stringify({ revision: "A", text, base: text, previous }),
  );
  const restored = await restoreDraft(address, id, snapshot, {
    open: async () => item,
  });
  assert.equal(restored.snapshot, undefined);
  assert.deepEqual(restored.recovery?.previous, previous);
  const changed = await restoreDraft(address, id, snapshot, {
    open: async () => ({
      ...item,
      revision: "B",
      config: { alias: "Elsewhere" },
    }),
  });
  assert.equal(changed.text, "alias: Elsewhere\n");
  assert.equal(changed.recovery, undefined);
  assert.throws(
    () => readSnapshot(JSON.stringify({ ...snapshot, previous: { text } })),
    /could not be read/,
  );
});

test("only unconfirmed new drafts carry the creation warning, open or closed", async () => {
  for (const [key, revision, expected] of [
    ["new:one", "creating", true],
    ["new:two", "", false],
    ["registered", "creating", false],
  ] as const) {
    const snapshot = { text: "alias: Lights", revision };
    const draft = new Draft(address.home, address.ref, { key, snapshot });
    for (const open of [[], [{ draft, dirty: true }]]) {
      const { found } = await localDrafts(
        [{ ...address, key }],
        open,
        async () => JSON.stringify(snapshot),
      );
      assert.equal(found.length, 1);
      assert.equal(Object.hasOwn(found[0], "creationPending"), expected);
      if (expected) assert.equal(found[0].creationPending, true);
    }
  }
});

test("the sidebar caches closed draft metadata and invalidates it when a live editor takes over", async () => {
  const cache = new Map();
  let reads = 0;
  const read = async () => {
    reads++;
    return JSON.stringify({
      text: "alias: Upstairs\ndescription: hidden contents",
      base: "alias: Before",
      revision: "A",
    });
  };
  for (let i = 0; i < 2; i++) {
    const result = await localDrafts([address], [], read, cache);
    assert.equal(result.found[0].name, "Upstairs");
    assert.equal(result.found[0].hasOriginal, true);
  }
  assert.equal(reads, 1);
  assert.ok(!JSON.stringify([...cache]).includes("hidden contents"));
  const draft = new Draft(address.home, address.ref, item);
  const live = await localDrafts(
    [address],
    [{ draft, dirty: true, text: "alias: Downstairs" }],
    read,
    cache,
  );
  assert.equal(live.found[0].name, "Downstairs");
  assert.equal(cache.size, 0);
  assert.equal(
    (await localDrafts([address], [], async () => undefined, cache)).found
      .length,
    0,
  );
});

test("open draft titles follow buffer edits and never cache status or unsafe names", async () => {
  const draft = new Draft(address.home, address.ref, item);
  const cache = new Map();
  async function entry(text: string) {
    const { found } = await localDrafts(
      [],
      [{ draft, dirty: true, text }],
      async () => assert.fail(),
      cache,
    );
    return found[0];
  }
  assert.equal((await entry("alias: Hall")).name, "Hall");
  draft.accessIssue = "inaccessible";
  assert.equal((await entry("alias: Hall")).accessIssue, "inaccessible");
  assert.equal((await entry("alias: Kitchen")).name, "Kitchen");
  assert.equal((await entry("alias: !secret name")).name, undefined);
  assert.equal((await entry("alias: Hall")).name, "Hall");
  assert.equal(cache.size, 0);
});

test("only new scripts and automations retain a pending category", () => {
  const pendingCategory = { id: "cat_A", name: "Lighting" };
  const text = "alias: Lights";
  for (const revision of ["", "creating"]) {
    const snapshot = readSnapshot(
      JSON.stringify({ text, revision, pendingCategory }),
    )!;
    const draft = new Draft(address.home, address.ref, {
      key: "new:one",
      snapshot,
    });
    assert.deepEqual(draft.pendingCategory, pendingCategory);
    assert.deepEqual(draft.recovery?.pendingCategory, pendingCategory);
    assert.equal(draft.text, text);
    for (const other of [
      new Draft(address.home, address.ref, { key: address.key, snapshot }),
      new Draft(
        address.home,
        { kind: "dashboard", id: "demo" },
        { key: "new:one", snapshot },
      ),
    ]) {
      assert.equal(other.pendingCategory, undefined);
      assert.equal(other.snapshot?.pendingCategory, undefined);
    }
  }
});

test("a new script keeps the ID it is called by until it is in the home", () => {
  const text = "alias: Lights";
  const read = (calledAs: unknown) =>
    readSnapshot(JSON.stringify({ text, revision: "", calledAs }))!;

  const snapshot = read("two_waits");
  const draft = new Draft(address.home, address.ref, {
    key: "new:one",
    snapshot,
  });
  assert.equal(draft.calledAs, "two_waits");
  assert.equal(draft.recovery?.calledAs, "two_waits");

  const saved = new Draft(address.home, address.ref, {
    key: address.key,
    snapshot,
  });
  assert.equal(saved.calledAs, undefined);
  for (const wrong of [null, 42, "", "script.two_waits", "$(icon)"]) {
    assert.equal(read(wrong).text, text);
    assert.equal(read(wrong).calledAs, undefined);
  }
});

test("bad optional category metadata never prevents recovery of the draft", () => {
  for (const pendingCategory of [
    null,
    {},
    { id: "bad/id", name: "Lights" },
    { id: "cat", name: " " },
    { id: "cat", name: "$(icon)" },
    { id: "cat", name: 42 },
  ]) {
    const saved = readSnapshot(
      JSON.stringify({ text: "alias: Lights", revision: "", pendingCategory }),
    );
    assert.equal(saved?.text, "alias: Lights");
    assert.equal(saved?.pendingCategory, undefined);
  }
});

test("offline scene recovery keeps the original and rejects a script with the same key", async () => {
  const scene: TabAddress = {
    ...address,
    ref: { kind: "scene", id: "scene.hall" },
  };
  const authority = await identity(scene.home, "scene", scene.key);
  const snapshot = {
    revision: "A",
    base: "name: Hall\nentities: {}\n",
    text: 'name: Hall\nentities:\n  light.hall: "off"\n',
  };
  const { found } = await localDrafts(
    [scene],
    [],
    async () => JSON.stringify(snapshot),
    new Map(),
  );
  assert.equal(found[0].name, "Hall");
  assert.equal(found[0].id, authority);
  const api = { open: async () => assert.fail("Unexpected remote read") };
  const draft = await restoreDraft(scene, authority, snapshot, api);
  assert.equal(draft.kind, "scene");
  assert.deepEqual(draft.recovery, snapshot);
  await assert.rejects(
    restoreDraft(scene, id, snapshot, api),
    /does not match/,
  );
});

test("the time of an edit is only kept when it is a time", () => {
  const read = (edited: unknown) =>
    readSnapshot(JSON.stringify({ text: "alias: Hall", revision: "A", edited }))
      ?.edited;
  assert.equal(read(1_766_000_000_000), 1_766_000_000_000);
  for (const edited of [undefined, null, 0, -1, "yesterday", {}])
    assert.equal(read(edited), undefined);
});

test("drafts are listed by home, and the newest edit first", async () => {
  const saved: Record<string, number | undefined> = {
    a: 1_000,
    b: 3_000,
    c: undefined,
    d: 2_000,
  };
  const ids = new Map<string, string>();
  const addresses = Object.keys(saved).map((key) => ({
    ...address,
    ref: { kind: "script" as const, id: "script." + key },
    key,
  }));
  for (const { home, ref, key } of addresses)
    ids.set(await identity(home, ref.kind, key), key);
  const { found } = await localDrafts(addresses, [], async (id) =>
    JSON.stringify({ text: "", revision: "A", edited: saved[ids.get(id)!] }),
  );
  assert.deepEqual(
    found.map(({ key }) => key),
    ["b", "d", "a", "c"],
  );
});
