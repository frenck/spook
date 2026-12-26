import "./own-lock.ts";

import assert from "node:assert/strict";
import {
  chmod,
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import {
  beside,
  historyKey,
  versionFiles,
} from "../../src/desktop/version-files.ts";
import { memoryVersions } from "../../src/editor/drafts/history/memory-store.ts";
import type {
  HistoryItem,
  Limits,
  Version,
} from "../../src/editor/drafts/history/versions.ts";
import { fakeSecrets } from "../storage.ts";

const home = "https://house.example/";
const other = "https://other.example/";
const item = (key = "hall", address = home): HistoryItem => ({
  home: address,
  ref: { kind: "script", id: "script." + key },
  key,
});
const version = (at: number, text = `alias: Secret ${at}\n`): Version => ({
  at: 1_700_000_000_000 + at,
  text,
  revision: "r" + at,
  origin: "saved",
  name: "Hall",
});

async function computer(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), "spook-history-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = join(folder, "history");
  const values = new Map<string, string>();
  const secrets = fakeSecrets(values);
  const files = async () =>
    (
      await readdir(root, { recursive: true, withFileTypes: true }).catch(
        () => [],
      )
    )
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  return {
    root,
    values,
    secrets,
    files,
    // Every window has its own store, on the same disk and keychain.
    window: (limits?: Limits) => versionFiles(root, secrets, limits),
  };
}

const kept = async (store: ReturnType<typeof versionFiles>, which = item()) =>
  (await store.list(which)).versions.map(({ revision }) => revision);

test("versions are still there after VS Code was closed", async (t) => {
  const { window } = await computer(t);
  const before = window();
  await before.signedIn(home, "lee");
  assert.equal(await before.add(item(), [version(1), version(2)]), true);

  const after = window();
  await after.signedIn(home, "lee");
  const { versions, unreadable } = await after.list(item());
  assert.deepEqual(versions, [version(2), version(1)]);
  assert.equal(unreadable, 0);
  assert.equal((await after.list(item(), 1)).versions.length, 1);
  assert.deepEqual(await after.items(home), [
    { item: item(), newest: version(2) },
  ]);
});

test("nothing on disk can be read or tells what it is about", async (t) => {
  const { window, files, root, values } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.add(item(), [version(1)]);

  const [path, ...more] = await files();
  assert.deepEqual(more, []);
  const content = (await readFile(path)).toString("latin1");
  for (const word of ["Secret", "alias", "hall", "house", "lee", "script"]) {
    assert.ok(!content.includes(word), word);
    assert.ok(!path.slice(root.length).includes(word), word);
  }
  // The key is only in the secrets of VS Code.
  const [{ key }] = Object.values<{ key: string }>(
    JSON.parse(values.get(historyKey)!),
  );
  assert.equal(Buffer.from(key, "base64").length, 32);
  if (process.platform !== "win32")
    assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("signing out deletes the history of that home and its key", async (t) => {
  const { window, files, values } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.signedIn(other, "lee");
  await store.add(item(), [version(1)]);
  await store.add(item("hall", other), [version(2)]);
  const key = JSON.parse(values.get(historyKey)!)[home].key;

  await store.forget(home);
  assert.equal((await files()).length, 1);
  assert.ok(!values.get(historyKey)!.includes(key));
  assert.deepEqual(Object.keys(JSON.parse(values.get(historyKey)!)), [other]);
  assert.deepEqual(await kept(store), []);
  assert.deepEqual(await kept(store, item("hall", other)), ["r2"]);

  await store.forget(other);
  assert.deepEqual(await files(), []);
  assert.equal(values.has(historyKey), false);

  // The same account starts with nothing.
  await store.signedIn(home, "lee");
  assert.deepEqual(await kept(store), []);
});

test("signing out deletes a history that lost its account too", async (t) => {
  const { window, files, values } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.add(item(), [version(1)]);
  const { account: _, ...entry } = JSON.parse(values.get(historyKey)!)[home];
  values.set(historyKey, JSON.stringify({ [home]: entry }));

  await store.forget(home);
  assert.deepEqual(await files(), []);
  assert.equal(values.has(historyKey), false);
});

test("hidden history is there again when the same account signs in", async (t) => {
  const { window, files } = await computer(t);
  const [store, elsewhere] = [window(), window()];
  await store.signedIn(home, "lee");
  await store.signedIn(other, "lee");
  await store.add(item(), [version(1)]);
  await store.add(item("hall", other), [version(2)]);

  await store.hide!(home);
  // Also after VS Code was closed, before anybody signed in.
  for (const window of [store, elsewhere]) {
    assert.deepEqual(await kept(window), []);
    assert.deepEqual(await window.items(home), []);
    assert.deepEqual(await kept(window, item("hall", other)), ["r2"]);
  }
  assert.equal(await store.add(item(), [version(3)]), false);
  assert.equal((await files()).length, 2);

  await elsewhere.signedIn(home, "lee");
  assert.deepEqual(await kept(elsewhere), ["r1"]);

  // Somebody else at that home gets nothing of it.
  await store.hide!(home);
  await store.signedIn(home, "sam");
  assert.deepEqual(await kept(store), []);
  assert.equal((await files()).length, 1);

  await store.hide!(other);
  await store.forget(other);
  assert.deepEqual(await files(), []);
});

test("files that cannot be deleted cannot be read either, and go later", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0)
    return t.skip("Needs a folder that refuses a deletion");
  const { window, files, values, root } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.add(item(), [version(1)]);
  const [folder] = await readdir(root);
  const [inner] = await readdir(join(root, folder));

  await chmod(join(root, folder, inner), 0o500);
  try {
    await store.forget(home);
    assert.equal((await files()).length, 1);
    assert.equal(values.has(historyKey), false);
  } finally {
    await chmod(join(root, folder, inner), 0o700);
  }

  await store.signedIn(home, "lee");
  assert.deepEqual(await files(), []);
  assert.deepEqual(await kept(store), []);
});

test("signing out fails out loud only when the history can still be read", async (t) => {
  const { window, files, secrets } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.add(item(), [version(1)]);
  secrets.delete = async () => {
    throw new Error("Keychain locked");
  };
  // The key stayed, but there is nothing left to read with it.
  await store.forget(home);
  assert.deepEqual(await files(), []);
});

test("another account on the same address starts without the history", async (t) => {
  const { window, files, values } = await computer(t);
  const first = window();
  await first.signedIn(home, "lee");
  await first.add(item(), [version(1)]);
  const key = JSON.parse(values.get(historyKey)!)[home].key;

  const second = window();
  await second.signedIn(home, "sam");
  assert.deepEqual(await kept(second), []);
  assert.deepEqual(await files(), []);
  assert.notEqual(JSON.parse(values.get(historyKey)!)[home].key, key);

  // The first window is still open, with the account from before.
  assert.equal(await first.add(item(), [version(2)]), false);
  assert.deepEqual(await kept(first), []);
  assert.deepEqual(await kept(second), []);
});

test("a sign-out that is late leaves the history of the next account alone", async (t) => {
  const { window, secrets } = await computer(t);
  const first = window();
  await first.signedIn(home, "lee");
  const second = window();

  const { get } = secrets;
  let reads = 0;
  secrets.get = async (key) => {
    const value = await get(key);
    // Between looking up what has to go, and letting go of its key.
    if (++reads === 1) {
      await second.signedIn(home, "sam");
      await second.add(item(), [version(2)]);
    }
    return value;
  };
  await first.forget(home);
  assert.deepEqual(await kept(second), ["r2"]);
});

test("another account sees nothing, also when the key could not be replaced", async (t) => {
  const { window, secrets } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.add(item(), [version(1)]);
  secrets.store = async () => {
    throw new Error("Keychain locked");
  };
  await assert.rejects(store.signedIn(home, "sam"), /Keychain/);
  assert.deepEqual(await kept(store), []);
  assert.deepEqual(await store.items(home), []);
});

test("two windows that save at the same moment both keep their version", async (t) => {
  const { window } = await computer(t);
  const windows = [window(), window()];
  await Promise.all(windows.map((store) => store.signedIn(home, "lee")));
  const saves = Array.from({ length: 10 }, (_, index) =>
    // The same moment, to the millisecond.
    windows[index % 2].add(item(), [version(1, `alias: ${index}\n`)]),
  );
  assert.ok((await Promise.all(saves)).every(Boolean));
  const { versions } = await windows[0].list(item());
  assert.equal(new Set(versions.map(({ text }) => text)).size, 10);
});

test("a save that ends after another window signed out leaves nothing", async (t) => {
  const { window, files, secrets } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.add(item(), [version(1)]);

  const get = secrets.get;
  let reads = 0;
  secrets.get = async (key) => {
    // Between writing the file and looking whether it may stay.
    if (++reads === 2) {
      secrets.get = get;
      await window().forget(home);
    }
    return get(key);
  };
  assert.equal(await store.add(item(), [version(2)]), false);
  assert.deepEqual(await files(), []);
});

test("a damaged file is skipped, and a renamed one as well", async (t) => {
  const { window, files, root } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  for (const at of [1, 2, 3]) await store.add(item(), [version(at)]);
  await store.add(item("attic"), [version(4)]);

  const damaged = (await files()).find((path) => path.includes("0002-"))!;
  await writeFile(damaged, "half a file");
  assert.deepEqual(await kept(store), ["r3", "r1"]);
  assert.equal((await store.list(item())).unreadable, 1);
  assert.equal(await store.add(item(), [version(5)]), true);

  // A version of one item never turns up as one of another.
  const attic = (await files()).find((path) => path.includes("0004-"))!;
  await writeFile(
    join(damaged, "..", attic.split("/").at(-1)!),
    await readFile(attic),
  );
  assert.deepEqual(await kept(store), ["r5", "r3", "r1"]);

  // Files that are not from Spook are left alone.
  await writeFile(join(root, "note.txt"), "");
  assert.deepEqual(await kept(store), ["r5", "r3", "r1"]);
});

test("what a crash left half written goes after an hour", async (t) => {
  const { window, files } = await computer(t);
  const store = window();
  await store.signedIn(home, "lee");
  await store.add(item(), [version(1)]);
  const [path] = await files();
  const id = "00000000-0000-4000-8000-000000000000";
  const partial = (at: number) => join(path, "..", `new-${at}-${id}`);
  const old = partial(Date.now() - 2 * 3_600_000);
  const fresh = partial(Date.now());
  await writeFile(old, "half");
  await writeFile(fresh, "half");

  await store.add(item(), [version(2)]);
  const left = await files();
  assert.ok(!left.includes(old));
  // This one can be from a window that is still writing.
  assert.ok(left.includes(fresh));
  assert.deepEqual(await kept(store), ["r2", "r1"]);
});

test("the oldest files go first, and one item keeps to its share", async (t) => {
  const { window, files } = await computer(t);
  const store = window({ versions: 3, item: 1e6, total: 1e6 });
  await store.signedIn(home, "lee");
  await store.add(item("attic"), [version(0)]);
  for (const at of [1, 2, 3, 4, 5]) await store.add(item(), [version(at)]);
  assert.deepEqual(await kept(store), ["r5", "r4", "r3"]);
  assert.deepEqual(await kept(store, item("attic")), ["r0"]);

  // Over all items together, the one from the attic is the oldest.
  const { size } = await stat((await files())[0]);
  const tight = window({ versions: 100, item: 1e6, total: size * 3 });
  await tight.signedIn(home, "lee");
  await tight.add(item(), [version(6)]);
  assert.deepEqual(await kept(tight, item("attic")), []);
  assert.equal((await kept(tight))[0], "r6");
});

test("turning it off deletes everything of every home", async (t) => {
  const { window, files, values } = await computer(t);
  const store = window();
  for (const address of [home, other]) {
    await store.signedIn(address, "lee");
    await store.add(item("hall", address), [version(1)]);
  }
  await store.clear();
  assert.deepEqual(await files(), []);
  assert.equal(values.has(historyKey), false);
  assert.equal(await store.add(item(), [version(2)]), false);
  assert.deepEqual(await files(), []);
});

test("nothing is written before it is known who signed in", async (t) => {
  const { window, files } = await computer(t);
  assert.equal(await window().add(item(), [version(1)]), false);
  assert.deepEqual(await files(), []);
});

test("a remote window writes nothing here, but signs out for this computer", async (t) => {
  const { window, files, values } = await computer(t);
  const local = window();
  await local.signedIn(home, "lee");
  await local.add(item(), [version(1)]);

  const remote = beside(memoryVersions(), window());
  await remote.signedIn(home, "lee");
  assert.equal(remote.lasting, false);
  await remote.add(item(), [version(2)]);
  assert.equal((await files()).length, 1);
  assert.deepEqual(await kept(remote), ["r2"]);

  // Closing its connection says nothing about the sign-in.
  await remote.leave!();
  assert.deepEqual(await kept(remote), []);
  assert.deepEqual(await kept(local), ["r1"]);

  await remote.forget(home);
  assert.deepEqual(await files(), []);
  assert.equal(values.has(historyKey), false);
});

const third = "https://third.example/";
const noise = (length: number) =>
  Array.from({ length }, () => Math.random().toString(36)).join("");

test("joining two homes pushes nothing of a third one out", async (t) => {
  const { files, window } = await computer(t);
  const before = window();
  for (const address of [home, other, third])
    await before.signedIn(address, "lee");
  // The oldest of all, and of a home that has nothing to do with this.
  await before.add(item("shed", third), [version(1)]);
  await before.add(item("hall", home), [version(5, noise(200))]);
  for (const at of [2, 3, 4])
    await before.add(item("hall", other), [version(at, noise(200))]);

  // All of it fits, and not by much.
  const sizes = await Promise.all(
    (await files()).map(async (file) => (await stat(file)).size),
  );
  const total = sizes.reduce((sum, size) => sum + size, 0) + 200;
  const store = window({ versions: 50, item: total, total });
  assert.equal(await store.crowded!(other, home), 0);
  await store.adopt!(other, home);
  assert.deepEqual(await kept(store, item("shed", third)), ["r1"]);
  assert.deepEqual(await kept(store), ["r5", "r4", "r3", "r2"]);
  assert.deepEqual(await kept(store, item("hall", other)), []);
  assert.equal((await files()).length, 5);
});

test("a move that stopped halfway goes on without anything twice", async (t) => {
  const { files, root, values, window } = await computer(t);
  const store = window();
  for (const address of [home, other]) await store.signedIn(address, "lee");
  await store.add(item("hall", home), [version(5)]);
  const [mine] = await files();
  for (const key of ["hall", "shed"])
    await store.add(item(key, other), [version(1), version(2)]);
  const keys = values.get(historyKey)!;
  const old = (await readdir(root)).find((name) => !mine.includes(name))!;
  await cp(join(root, old), join(root, "../old"), { recursive: true });

  // As if it stopped after writing, and before anything was removed.
  await store.adopt!(other, home);
  await cp(join(root, "../old"), join(root, old), { recursive: true });
  values.set(historyKey, keys);
  assert.equal((await files()).length, 9);

  await Promise.all([
    window().adopt!(other, home),
    window().adopt!(other, home),
  ]);
  assert.equal((await files()).length, 5);
  assert.deepEqual(await kept(store), ["r5", "r2", "r1"]);
  assert.deepEqual(await kept(store, item("shed")), ["r2", "r1"]);
  const items = await window().items(home);
  assert.ok(items.every((entry) => entry.item.home === home));
});

test("a file the disk does not give now stays for the next time", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) return t.skip();
  const { files, window } = await computer(t);
  const store = window();
  for (const address of [home, other]) await store.signedIn(address, "lee");
  await store.add(item("hall", other), [version(1)]);
  const [file] = await files();
  await chmod(file, 0);
  await assert.rejects(store.adopt!(other, home));
  await chmod(file, 0o600);
  await store.adopt!(other, home);
  assert.deepEqual(await kept(store), ["r1"]);
});
