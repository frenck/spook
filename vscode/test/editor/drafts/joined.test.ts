import assert from "node:assert/strict";
import test from "node:test";

import { Draft, identity } from "../../../src/editor/drafts/draft.ts";
import { recoveryStore } from "../../../src/editor/drafts/recovery-store.ts";

const old = "http://homeassistant.local:8123/";
const kept = "https://home.example/";
const hall = { kind: "automation", id: "automation.hall" } as const;
const night = { kind: "script", id: "script.night" } as const;

// One workspace that is opened again and again, on one keychain.
function workspace() {
  const state = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const open = (joined = {}) =>
    recoveryStore(
      {
        workspaceState: {
          keys: () => [...state.keys()],
          get: <T>(key: string, fallback?: T) =>
            (state.get(key) ?? fallback) as T,
          async update(key, value) {
            if (value === undefined) state.delete(key);
            else state.set(key, value);
          },
        },
        secrets: {
          get: async (key) => secrets.get(key),
          store: async (key, value) => void secrets.set(key, value),
          delete: async (key) => void secrets.delete(key),
        },
      },
      joined,
    );
  return { state, secrets, open };
}

const place = (home: string, ref: typeof hall | typeof night) => ({
  home,
  ref,
  key: "42",
  uri: `spook://home/${new URL(home).host}/${ref.id}.yaml`,
});
const draft = (home: string, ref: typeof hall | typeof night, text: string) =>
  new Draft(home, ref, {
    key: "42",
    snapshot: { text, base: "alias: Hall\n", revision: "r1" },
  });

test("a draft and its tab go along to the home that stays", async () => {
  const { open, secrets } = workspace();
  const before = open();
  const tab = place(old, hall);
  await before.remember(tab.uri, tab);
  await before.persist(tab, draft(old, hall, "alias: Changed\n"));

  const after = open({ [old]: kept });
  assert.deepEqual(await after.moved, []);
  const id = await identity(kept, "automation", "42");
  assert.equal((await after.read(id))?.text, "alias: Changed\n");
  assert.equal((await after.restorableTab(tab.uri))?.home, kept);
  const { found } = await after.list([]);
  assert.deepEqual(
    found.map(({ home }) => home),
    [kept],
  );
  assert.equal(secrets.size, 1);

  // Starting again does not move it another time.
  const again = open({ [old]: kept });
  assert.deepEqual(await again.moved, []);
  assert.equal((await again.read(id))?.text, "alias: Changed\n");
});

test("the same item changed in both homes keeps both, and says which", async () => {
  const { open } = workspace();
  const before = open();
  await before.persist(place(old, hall), draft(old, hall, "alias: Old\n"));
  await before.persist(place(kept, hall), draft(kept, hall, "alias: Kept\n"));
  await before.persist(place(old, night), draft(old, night, "alias: Night\n"));

  const after = open({ [old]: kept });
  const left = await after.moved;
  assert.deepEqual(
    left.map(({ home, ref }) => [home, ref.id]),
    [[old, hall.id]],
  );
  const texts = async (home: string) =>
    (await after.read(await identity(home, "automation", "42")))?.text;
  assert.equal(await texts(kept), "alias: Kept\n");
  assert.equal(await texts(old), "alias: Old\n");
  const { found } = await after.list([]);
  assert.deepEqual(
    found.map(({ home, ref }) => [home, ref.id]).sort(),
    [
      [old, hall.id],
      [kept, hall.id],
      [kept, night.id],
    ].sort(),
  );
});

test("a keychain that fails leaves the draft where it was", async () => {
  const { open, secrets } = workspace();
  const before = open();
  await before.persist(place(old, hall), draft(old, hall, "alias: Old\n"));
  const set = secrets.set.bind(secrets);
  secrets.set = () => {
    throw new Error("locked");
  };
  const failed = open({ [old]: kept });
  await failed.moved.catch(() => undefined);
  secrets.set = set;

  const after = open({ [old]: kept });
  assert.deepEqual(await after.moved, []);
  const id = await identity(kept, "automation", "42");
  assert.equal((await after.read(id))?.text, "alias: Old\n");
});

test("a draft from before the workspaces had their own copies goes along", async (t) => {
  const tab = place(old, hall);
  const id = await identity(old, "automation", "42");
  for (const name of ["spook.recovery." + id, "spook.tab." + tab.uri])
    await t.test(name.split(".")[1], async () => {
      const { open, state, secrets } = workspace();
      const copy = JSON.stringify(
        draft(old, hall, "alias: Changed\n").recovery,
      );
      state.set(name, tab);
      secrets.set("spook.draft." + id, copy);

      const after = open({ [old]: kept });
      assert.deepEqual(await after.moved, []);
      const { found, unreadable } = await after.list([]);
      assert.deepEqual(
        [found.map(({ home }) => home), unreadable],
        [[kept], 0],
      );
      assert.equal((await after.read(found[0].id))?.text, "alias: Changed\n");
      // Another workspace may still count on the old copy.
      assert.equal(secrets.get("spook.draft." + id), copy);

      const again = open({ [old]: kept });
      assert.equal((await again.read(found[0].id))?.text, "alias: Changed\n");
      await again.remove(found[0].id);
      assert.deepEqual((await open({ [old]: kept }).list([])).found, []);
    });
});
