import assert from "node:assert/strict";
import test from "node:test";
import { Draft, identity } from "../../../src/editor/drafts/draft.ts";
import { recoveryStore } from "../../../src/editor/drafts/recovery-store.ts";
import type { TabAddress } from "../../../src/editor/drafts/restore.ts";

function storage(read?: (key: string) => void) {
  const state = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const store = recoveryStore({
    workspaceState: {
      keys: () => [...state.keys()],
      get: <T>(key: string, fallback?: T) => (state.get(key) ?? fallback) as T,
      async update(key, value) {
        if (value === undefined) state.delete(key);
        else state.set(key, value);
      },
    },
    secrets: {
      async get(key) {
        read?.(key);
        return secrets.get(key);
      },
      async store(key, value) {
        secrets.set(key, value);
      },
      async delete(key) {
        secrets.delete(key);
      },
    },
  });
  return { store, state, secrets };
}

const address: TabAddress = {
  home: "https://one.example/",
  ref: { kind: "automation", id: "automation.hall" },
  uri: "spook://home-1/one.example/automations/hall.yaml",
  key: "42",
};
const id = await identity(address.home, address.ref.kind, address.key);
const snapshot = {
  text: "# private change\nalias: [",
  base: "# original\nalias: Hall\n",
  revision: "revision-a",
};
function edited(tab = address) {
  return new Draft(tab.home, tab.ref, { key: tab.key, snapshot });
}

test("a closed draft survives forgetting and reusing a mounted filename", async () => {
  const { store, secrets, state } = storage();
  await store.remember(address.uri, address);
  await store.persist(address, edited());
  await store.forget(address.uri);
  assert.equal(store.tab(address.uri), undefined);
  await store.remember(address.uri, { ...address, key: "new" });
  const { found } = await store.list([]);
  assert.deepEqual(found, [
    { id, home: address.home, ref: address.ref, key: "42", dirty: false },
  ]);
  assert.deepEqual(await store.read(id), snapshot);
  assert.equal(secrets.size, 1);
  assert.doesNotMatch(
    JSON.stringify([...state, ...found]),
    /private change|original|revision-a/,
  );
});

test("migrate an older tab-only recovery address before removing the tab", async () => {
  const { store, secrets } = storage();
  await store.remember(address.uri, address);
  secrets.set(
    "spook.draft." + id,
    JSON.stringify({ revision: "v1", text: "" }),
  );
  assert.equal((await store.list([])).found.length, 1);
  await store.forget(address.uri);
  assert.equal((await store.list([])).found[0].id, id);
  assert.equal((await store.read(id))?.base, undefined);
});

test("one live buffer wins over duplicate tab records and different homes stay separate", async () => {
  const { store } = storage();
  const second = { ...address, home: "https://two.example/" };
  await store.persist(second, edited(second));
  await store.persist(address, edited());
  await store.remember(address.uri, address);
  const draft = edited();
  const { found } = await store.list([{ draft, dirty: true }]);
  assert.deepEqual(
    found.map((item) => [item.home, item.dirty]),
    [
      [address.home, true],
      [second.home, false],
    ],
  );
  draft.text = snapshot.base;
  assert.deepEqual(
    (await store.list([{ draft, dirty: false }])).found.map(
      (item) => item.home,
    ),
    [second.home],
  );
});

test("a dirty tab appears before its first local save", async () => {
  const { store } = storage();
  const draft = edited();
  draft.text = snapshot.base;
  assert.equal((await store.list([{ draft, dirty: true }])).found[0].id, id);
  assert.equal((await store.list([])).found.length, 0);
});

test("a pending save cannot resurrect reverted changes", async () => {
  const { store } = storage();
  const draft = edited();
  const save = store.persist(address, draft);
  draft.text = snapshot.base;
  const revert = store.persist(address, draft);
  await Promise.all([save, revert]);
  assert.equal(await store.read(id), undefined);
  assert.deepEqual(await store.list([]), { found: [], unreadable: 0 });
});

test("one damaged record never exposes its YAML or hides the other drafts", async () => {
  const { store, secrets } = storage();
  await store.remember(address.uri, address);
  const other = { ...address, key: "other" };
  await store.persist(other, edited(other));
  for (const raw of [
    "private change",
    '{"text":"private change","revision":2}',
    '{"text":"x","base":[],"revision":"a"}',
  ]) {
    secrets.set("spook.draft." + id, raw);
    const { found, unreadable } = await store.list([]);
    assert.equal(unreadable, 1);
    assert.deepEqual(
      found.map((item) => item.key),
      ["other"],
    );
    await assert.rejects(store.read(id), {
      message: "The local recovery copy could not be read.",
    });
    assert.equal(secrets.get("spook.draft." + id), raw);
  }
});

test("departure reads only the selected home's recovery copies and legacy addresses", async () => {
  const reads: string[] = [];
  const { store, secrets } = storage((key) => reads.push(key));
  const second = { ...address, home: "https://other.example/" };
  await store.persist(second, edited(second));
  const legacy = { ...address, key: "older" };
  const oldId = await identity(legacy.home, legacy.ref.kind, legacy.key);
  await store.remember("legacy", legacy);
  secrets.set("spook.draft." + oldId, "broken");
  const pending = store.persist(address, edited());
  const { found, unreadable } = await store.list(
    [{ draft: edited(second), dirty: true }],
    undefined,
    address.home,
  );
  await pending;
  assert.equal(unreadable, 1);
  assert.deepEqual(
    found.map((item) => item.id),
    [id],
  );
  assert.deepEqual(
    reads.sort(),
    ["spook.draft." + id, "spook.draft." + oldId].sort(),
  );
});

function dashboard(key: string): TabAddress {
  return { ...address, key, ref: { kind: "dashboard", id: key } };
}

test("closed dashboard copies await writes and only read matching unopened identities once", async () => {
  const reads: string[] = [];
  const { store, secrets } = storage((key) => reads.push(key));
  const home = address.home;
  const panel = dashboard("wall-panel");
  for (const tab of [
    address,
    { ...panel, home: "https://other.example/" },
    dashboard("open"),
    { ...panel, key: "different" },
    { ...panel, key: "new:one" },
    dashboard("new:two"),
    dashboard("../outside"),
  ])
    await store.persist(tab, edited(tab));
  const old = dashboard("legacy");
  const oldId = await identity(home, "dashboard", old.key);
  await store.remember("legacy", old);
  secrets.set(
    "spook.draft." + oldId,
    JSON.stringify({ text: "views: []", revision: "old" }),
  );
  await store.remember("duplicate", panel);
  const pending = store.persist(panel, edited(panel));
  const copies = await store.dashboardCopies(
    home,
    new Set(["open"]),
    () => true,
  );
  await pending;
  assert.deepEqual(
    copies,
    new Map([
      [panel.key, snapshot.text],
      [old.key, "views: []"],
    ]),
  );
  assert.deepEqual(
    reads.sort(),
    [
      "spook.draft." + oldId,
      "spook.draft." + (await identity(home, "dashboard", panel.key)),
    ].sort(),
  );
});

test("previous-only and missing snapshots do not mask saved dashboards, unreadable copies do", async () => {
  const { store, secrets } = storage();
  const home = address.home;
  for (const [key, raw] of [
    ["missing", undefined],
    ["same", JSON.stringify({ ...snapshot, text: snapshot.base })],
    [
      "previous",
      JSON.stringify({
        ...snapshot,
        text: snapshot.base,
        previous: { revision: "old", text: "views: []" },
      }),
    ],
    ["broken", "private YAML"],
    ["empty", JSON.stringify({ ...snapshot, text: "" })],
  ] as const) {
    await store.remember(key, dashboard(key));
    if (raw)
      secrets.set(
        "spook.draft." + (await identity(home, "dashboard", key)),
        raw,
      );
  }
  assert.deepEqual(
    await store.dashboardCopies(home, new Set(), () => true),
    new Map([
      ["broken", undefined],
      ["empty", ""],
    ]),
  );
});

test("a stale search stops reading secrets and drops previously read copies", async () => {
  let reads = 0;
  const { store } = storage(() => reads++);
  for (const key of ["first", "second"]) {
    const tab = dashboard(key);
    await store.persist(tab, edited(tab));
  }
  assert.deepEqual(
    await store.dashboardCopies(address.home, new Set(), () => false),
    new Map(),
  );
  assert.equal(reads, 0);
  assert.deepEqual(
    await store.dashboardCopies(address.home, new Set(), () => reads === 0),
    new Map(),
  );
  assert.equal(reads, 1);
});
