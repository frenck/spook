import assert from "node:assert/strict";
import test from "node:test";

import { Draft, identity } from "../../../src/editor/drafts/draft.ts";
import { recoveryStore } from "../../../src/editor/drafts/recovery-store.ts";
import type {
  LocalDraft,
  TabAddress,
} from "../../../src/editor/drafts/restore.ts";

function storage(
  read?: (key: string) => unknown,
  secrets = new Map<string, string>(),
  state = new Map<string, unknown>(),
) {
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
        await read?.(key);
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
  const retiring = store.forget(address.uri);
  assert.equal(await store.restorableTab(address.uri), undefined);
  await retiring;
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
  const state = new Map<string, unknown>([
    ["spook.tab." + address.uri, address],
  ]);
  const { store, secrets } = storage(undefined, undefined, state);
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

test("reusing a mounted filename while forgetting its old tab preserves both addresses", async () => {
  const state = new Map<string, unknown>([
    ["spook.tab." + address.uri, address],
  ]);
  const secrets = new Map([["spook.draft." + id, JSON.stringify(snapshot)]]);
  const { store } = storage(undefined, secrets, state);
  const replacement = { ...address, key: "replacement" };
  await Promise.all([
    store.forget(address.uri),
    store.remember(address.uri, replacement),
  ]);
  const restarted = storage(undefined, secrets, state).store;
  assert.equal(restarted.tab(address.uri)?.key, replacement.key);
  assert.deepEqual(await restarted.read(id), snapshot);
  assert.deepEqual(
    (await restarted.list([])).found.map((item) => item.id),
    [id],
  );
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

test("a missing scoped secret after restart is unreadable, even with an older profile copy", async () => {
  const { store, secrets, state } = storage();
  await store.remember(address.uri, address);
  await store.persist(address, edited());
  assert.deepEqual(await store.read(id), snapshot);
  secrets.clear();
  const legacy = "spook.draft." + id;
  secrets.set(legacy, JSON.stringify(snapshot));
  const reads: string[] = [];
  const restarted = storage((key) => reads.push(key), secrets, state).store;
  await assert.rejects(restarted.read(id));
  assert.deepEqual(await restarted.list([]), { found: [], unreadable: 1 });
  assert.equal(await restarted.hasDrafts(address.home), true);
  assert.equal(await restarted.hasDrafts("https://other.example/"), false);
  assert.equal(await restarted.hasDrafts(), true);
  assert.ok(!reads.includes(legacy));
});

test("offer cleanup only for missing scoped drafts in the selected home", async () => {
  const { store, secrets, state } = storage();
  const other = { ...address, home: "https://two.example/" };
  await store.persist(other, edited(other));
  await store.remember(address.uri, address);
  await store.persist(address, edited());
  secrets.clear();
  const damaged = { ...address, key: "damaged" };
  await store.persist(damaged, edited(damaged));
  const [damagedKey] = secrets.keys();
  secrets.set(damagedKey, "private broken snapshot");
  const legacy = { ...address, key: "legacy" };
  state.set(
    "spook.recovery." +
      (await identity(legacy.home, legacy.ref.kind, legacy.key)),
    legacy,
  );
  const restarted = storage(undefined, secrets, state).store;
  const missing: LocalDraft[] = [];
  assert.deepEqual(await restarted.list([], new Map(), address.home, missing), {
    found: [],
    unreadable: 2,
  });
  assert.equal(missing.length, 1);
  const [entry] = missing;
  assert.equal(entry.id, id);
  assert.equal(entry.home, address.home);
  assert.equal(entry.key, address.key);
  assert.deepEqual(entry.ref, address.ref);
  assert.equal(await restarted.forgetMissing(entry), true);
  assert.equal(await restarted.forgetMissing(entry), false);
  assert.equal(await restarted.read(id), undefined);
  const remaining: LocalDraft[] = [];
  assert.equal(
    (await restarted.list([], new Map(), undefined, remaining)).unreadable,
    2,
  );
  assert.deepEqual(
    remaining.map((item) => item.home),
    [other.home],
  );
  assert.equal(secrets.get(damagedKey), "private broken snapshot");
});

test("forgetting a missing draft survives a late keychain restore until a new edit", async () => {
  const { store, secrets, state } = storage();
  await store.persist(address, edited());
  const [[key, raw]] = secrets;
  secrets.clear();
  const missing: LocalDraft[] = [];
  await store.list([], new Map(), address.home, missing);
  assert.equal(await store.forgetMissing(missing[0]), true);
  secrets.set(key, raw);
  const restarted = storage(undefined, secrets, state).store;
  assert.equal(await restarted.hasDrafts(address.home), false);
  assert.equal(await restarted.read(id), undefined);
  const next = edited();
  next.text = "alias: New draft";
  await restarted.persist(address, next);
  assert.equal((await restarted.read(id))?.text, next.text);
});

test("a recovered secret cancels stale cleanup without losing the draft", async () => {
  const { store, secrets } = storage();
  await store.persist(address, edited());
  const [[key, raw]] = secrets;
  secrets.delete(key);
  const missing: LocalDraft[] = [];
  await store.list([], new Map(), address.home, missing);
  assert.equal(missing.length, 1);
  secrets.set(key, raw);
  assert.equal(await store.forgetMissing(missing[0]), false);
  assert.deepEqual(await store.read(id), snapshot);
  const result = await store.list([]);
  assert.deepEqual(
    result.found.map((item) => item.id),
    [id],
  );
  assert.equal(result.unreadable, 0);
});

test("clean historical tabs and legacy locators need no recovery secret after restart", async () => {
  const { store, secrets, state } = storage();
  await store.remember(address.uri, address);
  await store.persist(address, edited());
  await store.remove(id);
  for (const records of [
    state,
    new Map([["spook.tab." + address.uri, address]]),
    new Map([["spook.recovery." + id, address]]),
  ]) {
    const restarted = storage(undefined, secrets, records).store;
    assert.equal(await restarted.read(id), undefined);
    assert.deepEqual(await restarted.list([]), { found: [], unreadable: 0 });
    assert.equal(await restarted.hasDrafts(address.home), false);
  }
});

test("one damaged record never exposes its YAML or hides the other drafts", async () => {
  const { store, secrets, state } = storage();
  state.set("spook.recovery." + id, address);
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
  const { store, secrets, state } = storage((key) => reads.push(key));
  const second = { ...address, home: "https://other.example/" };
  await store.persist(second, edited(second));
  const legacy = { ...address, key: "older" };
  const oldId = await identity(legacy.home, legacy.ref.kind, legacy.key);
  state.set("spook.recovery." + oldId, legacy);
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
    [
      "spook.draft." + state.get("spook.draftNamespace") + "." + id,
      "spook.draft." + oldId,
    ].sort(),
  );
});

function dashboard(key: string): TabAddress {
  return { ...address, key, ref: { kind: "dashboard", id: key } };
}

test("closed dashboard copies await writes and only read matching unopened identities once", async () => {
  const reads: string[] = [];
  const { store, secrets, state } = storage((key) => reads.push(key));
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
  state.set("spook.recovery." + oldId, old);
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
      "spook.draft." +
        state.get("spook.draftNamespace") +
        "." +
        (await identity(home, "dashboard", panel.key)),
    ].sort(),
  );
});

test("previous-only and missing snapshots do not mask saved dashboards, unreadable copies do", async () => {
  const { store, secrets, state } = storage();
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
    state.set(
      "spook.recovery." + (await identity(home, "dashboard", key)),
      dashboard(key),
    );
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

test("recovery searches bound concurrent reads and preserve locator order", async () => {
  let active = 0;
  let peak = 0;
  let count = 0;
  const { store } = storage(async () => {
    peak = Math.max(peak, ++active);
    const first = ++count === 1;
    await new Promise<void>((done) => setImmediate(done));
    if (first) await new Promise<void>((done) => setImmediate(done));
    active--;
  });
  const tabs = Array.from({ length: 19 }, (_, i) => dashboard("panel-" + i));
  for (const tab of tabs) await store.persist(tab, edited(tab));
  await store.remember("duplicate", tabs[0]);
  const copies = await store.dashboardCopies(
    address.home,
    new Set(),
    () => true,
  );
  assert.deepEqual(
    [...copies.keys()],
    tabs.map((tab) => tab.key),
  );
  assert.equal(peak, 8);
  assert.equal(count, tabs.length);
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

test("two workspaces sharing secrets can edit and discard the same document independently", async () => {
  const a = storage();
  const reads: string[] = [];
  const b = storage((key) => reads.push(key), a.secrets);
  await a.store.persist(address, edited());
  await b.store.remember(address.uri, address);
  assert.equal(await b.store.read(id), undefined);
  assert.deepEqual(await b.store.list([]), { found: [], unreadable: 0 });
  assert.deepEqual(reads, []);
  const draft = edited();
  draft.text = "alias: Second";
  await b.store.persist(address, draft);
  assert.equal(a.secrets.size, 2);
  assert.deepEqual(await a.store.read(id), snapshot);
  const reopened = storage(undefined, a.secrets, b.state);
  assert.equal((await reopened.store.read(id))?.text, draft.text);
  await reopened.store.remove(id);
  assert.equal(await reopened.store.read(id), undefined);
  assert.deepEqual(await a.store.read(id), snapshot);
  assert.equal(a.secrets.size, 1);
});

test("only matching legacy locators authorize profile reads, never a freshly opened tab", async () => {
  const raw = JSON.stringify(snapshot);
  const secrets = new Map([["spook.draft." + id, raw]]);
  const reads: string[] = [];
  const fresh = storage((key) => reads.push(key), secrets);
  await fresh.store.remember(address.uri, address);
  assert.equal(await fresh.store.read(id), undefined);
  const next = storage((key) => reads.push(key), secrets, fresh.state);
  assert.equal(await next.store.read(id), undefined);
  await next.store.forget(address.uri);
  await next.store.remove(id);
  assert.deepEqual(reads, []);
  assert.equal(secrets.get("spook.draft." + id), raw);
});

test("discarded legacy snapshots cannot return through old tabs or affect another workspace", async () => {
  const key = "spook.draft." + id;
  const secrets = new Map([[key, JSON.stringify(snapshot)]]);
  const legacy = () =>
    storage(
      undefined,
      secrets,
      new Map([
        ["spook.tab." + address.uri, address],
        ["spook.recovery." + id, address],
      ]),
    );
  const other = legacy();
  for (const overwrite of [true, false]) {
    const { store, state } = legacy();
    assert.deepEqual(await store.read(id), snapshot);
    if (overwrite) {
      const draft = edited();
      draft.text = "alias: Local";
      await store.persist(address, draft);
      assert.equal((await store.read(id))?.text, draft.text);
      draft.text = snapshot.base;
      await store.persist(address, draft);
    } else await store.remove(id);
    const reopened = storage(undefined, secrets, state);
    assert.equal(await reopened.store.read(id), undefined);
    assert.deepEqual((await reopened.store.list([])).found, []);
    assert.deepEqual(await other.store.read(id), snapshot);
  }
});

test("the account guard waits for pending recovery and includes previous-only drafts", async () => {
  const reads: string[] = [];
  const { store } = storage((key) => reads.push(key));
  const other = { ...address, home: "https://two.example/" };
  await store.persist(other, edited(other));
  assert.equal(await store.hasDrafts(address.home), false);
  assert.deepEqual(reads, []);
  const previous = new Draft(address.home, address.ref, {
    key: address.key,
    snapshot: {
      ...snapshot,
      text: snapshot.base,
      previous: { text: "alias: Older", revision: "older" },
    },
  });
  const save = store.persist(address, previous);
  assert.equal(await store.hasDrafts(address.home), true);
  await save;
  assert.equal(reads.length, 1);
  const remove = store.remove(id);
  assert.equal(await store.hasDrafts(address.home), false);
  await remove;
});

test("the account guard stops at the first unreadable legacy tab for the selected home", async () => {
  for (const denied of [true, false]) {
    const reads: string[] = [];
    const key = "spook.draft." + id;
    const { store } = storage(
      (name) => {
        reads.push(name);
        if (denied) throw Error("unavailable");
      },
      new Map([[key, "invalid"]]),
      new Map([
        ["spook.tab.other", { ...address, home: "https://other.example/" }],
        ["spook.tab.first", address],
        ["spook.tab.next", { ...address, key: "next" }],
      ]),
    );
    assert.equal(await store.hasDrafts(address.home), true);
    assert.deepEqual(reads, [key]);
  }
});

function confirmed(loaded: boolean) {
  const draft = edited();
  draft.text = "alias: Lights\n";
  const expected = draft.recovery!;
  const saved = new Draft(address.home, address.ref, {
    key: address.key,
    snapshot: {
      text: draft.text,
      base: draft.text,
      revision: "revision-b",
      previous: loaded
        ? undefined
        : { text: snapshot.base, revision: snapshot.revision },
    },
  });
  return { draft, expected, saved };
}

test("late confirmation clears only the submitted recovery or keeps a reviewed restore after reload failure", async () => {
  for (const loaded of [true, false]) {
    const { store } = storage();
    const { draft, expected, saved } = confirmed(loaded);
    const staging = store.persist(address, draft);
    const result = store.persistIfUnchanged(
      address,
      saved,
      expected,
      () => true,
    );
    await staging;
    assert.equal(await result, true);
    assert.deepEqual(await store.read(id), saved.recovery);
    assert.equal((await store.list([])).found.length, 0);
    assert.equal(await store.hasDrafts(address.home), !loaded);
  }
});

test("a late save never overwrites newer edits or reinstates a discarded recovery", async () => {
  for (const change of ["text", "revision", "remove"]) {
    const { store } = storage();
    const { draft, expected, saved } = confirmed(false);
    await store.persist(address, draft);
    if (change === "text") draft.text += "mode: single\n";
    if (change === "revision") draft.revision = "newer";
    const update =
      change === "remove" ? store.remove(id) : store.persist(address, draft);
    const result = store.persistIfUnchanged(
      address,
      saved,
      expected,
      () => true,
    );
    await update;
    assert.equal(await result, false);
    assert.deepEqual(
      await store.read(id),
      change === "remove" ? undefined : draft.recovery,
    );
  }
});

test("recheck the live tab after the secret read before updating recovery", async () => {
  for (const loaded of [true, false]) {
    let current = true;
    const { store } = storage(() => {
      current = false;
    });
    const { draft, expected, saved } = confirmed(loaded);
    await store.persist(address, draft);
    assert.equal(
      await store.persistIfUnchanged(address, saved, expected, () => current),
      false,
    );
    assert.deepEqual(await store.read(id), expected);
  }
});

test("a lost namespace permits forgetting the orphaned link without deleting secrets", async () => {
  const { store, state, secrets } = storage();
  await store.persist(address, edited());
  state.delete("spook.draftNamespace");
  const restarted = storage(undefined, secrets, state).store;
  const missing: LocalDraft[] = [];
  assert.equal(await restarted.hasDrafts(), true);
  await restarted.list([], undefined, address.home, missing);
  assert.equal(missing.length, 1);
  assert.equal(await restarted.forgetMissing(missing[0]), true);
  assert.equal(await restarted.hasDrafts(), false);
  assert.equal(secrets.size, 1);
});
