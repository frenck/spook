import assert from "node:assert/strict";
import test from "node:test";

import {
  type DocumentRef,
  identity,
} from "../../../src/editor/drafts/draft.ts";
import { recoveryStore } from "../../../src/editor/drafts/recovery-store.ts";
import { searchFiles } from "../../../src/editor/search/home-search.ts";
import { recoveredFiles } from "../../../src/editor/search/recovered.ts";

const home = "https://one.example/";
const ref: DocumentRef = { kind: "automation", id: "automation.hall" };
function storage() {
  const values = new Map<string, unknown>();
  const snapshots = new Map<string, string>();
  const reads: string[] = [];
  const store = recoveryStore({
    workspaceState: {
      keys: () => [...values.keys()],
      get: <T>(key: string, fallback?: T) => (values.get(key) ?? fallback) as T,
      async update(key, value) {
        values.set(key, value);
      },
    },
    secrets: {
      async get(key) {
        reads.push(key);
        return snapshots.get(key);
      },
      async store() {
        assert.fail();
      },
      async delete() {
        assert.fail();
      },
    },
  });
  async function add(
    key: string,
    text: string | undefined,
    document = ref,
    source = home,
    uri = key,
  ) {
    const id = await identity(source, document.kind, key);
    const address = { home: source, key, ref: document, uri };
    values.set("spook.recovery." + id, address);
    await store.remember(id, address);
    snapshots.set(
      "spook.draft." + id,
      text === undefined
        ? "unreadable private data"
        : JSON.stringify({ text, base: "original", revision: "one" }),
    );
    return id;
  }
  return { store, add, reads };
}

test("search scoped copies once per identity and retain the local address for reopening", async () => {
  const { store, add, reads } = storage();
  await add("same", "private", ref, "https://other.example/");
  await add("invalid", "private", { kind: "dashboard", id: "other" });
  await add("same", "", ref);
  const script = { kind: "script", id: "script.wakeup" } as const;
  const id = await add("same", "entity_id: light.desk", script);
  await add("panel", "original", { kind: "dashboard", id: "panel" });
  const recovered = await recoveredFiles(home, store, () => true);
  assert.equal(reads.length, 3);
  assert.equal(recovered.truncated, false);
  const results = searchFiles(
    {
      files: [{ ref, key: "same", text: "entity_id: light.desk" }],
      truncated: false,
    },
    recovered.files,
    "light.desk",
    "reference",
  );
  assert.equal(results.hits.length, 1);
  assert.deepEqual(results.hits[0].file.local, {
    home,
    key: "same",
    ref: script,
    id,
    dirty: false,
  });
});

test("unreadable copies mask saved matches and report partial results", async () => {
  const { store, add } = storage();
  await add("broken", undefined);
  await add("new:one", "entity_id: light.hall", {
    kind: "script",
    id: "New script",
  });
  await add("new:old", "obsolete", ref, home, "broken");
  const result = await recoveredFiles(home, store, () => true);
  assert.equal(result.truncated, true);
  assert.deepEqual(
    result.files.map((file) => file.key),
    ["broken", "new:one"],
  );
  assert.equal(result.files[0].text, "");
  assert.equal(result.files[1].local?.ref.id, "New script");
  assert.doesNotMatch(JSON.stringify(result), /private|obsolete/);
});

test("stop secret reads and discard earlier copies on cancellation", async () => {
  const { store, add, reads } = storage();
  await add("one", "private");
  await add("two", "private");
  for (const current of [() => false, () => reads.length === 0])
    assert.deepEqual(await recoveredFiles(home, store, current), {
      files: [],
      truncated: false,
    });
  assert.equal(reads.length, 1);
});
