import assert from "node:assert/strict";
import test from "node:test";
import { recentDocuments } from "../../../src/editor/workspace/recent.ts";

function fixture() {
  const values = new Map<string, unknown>();
  const globalState = {
    get<T>(key: string, fallback?: T): T {
      return (values.get(key) ?? fallback) as T;
    },
    async update(key: string, value: unknown) {
      await Promise.resolve();
      values.set(key, value);
    },
  };
  return { values, globalState };
}

const hall = { kind: "automation", id: "automation.hall" } as const;
const night = { kind: "script", id: "script.night" } as const;

test("recents remain private to the home, deduplicate and store references only", async () => {
  const context = fixture();
  const recent = recentDocuments(context);
  const draft = { ...hall, text: "secret YAML", label: "Family" };
  await Promise.all([
    recent.record("a", draft),
    recent.record("b", night),
    recent.record("a", night),
    recent.record("a", draft),
  ]);
  assert.deepEqual([...context.values.values()], [[hall, night], [night]]);
  const restored = recentDocuments(context);
  assert.deepEqual(restored.list("a"), [hall, night]);
  assert.deepEqual(restored.list("b"), [night]);
  assert.deepEqual(restored.list("c"), []);
});

test("only the ten most recent references survive rapid opens", async () => {
  const recent = recentDocuments(fixture());
  const refs = Array.from({ length: 15 }, (_, i) => ({
    kind: "dashboard" as const,
    id: "view-" + i,
  }));
  await Promise.all(refs.map((ref) => recent.record("a", ref)));
  assert.deepEqual(recent.list("a"), refs.reverse().slice(0, 10));
});

test("ignore malformed references and recover from failed writes", async () => {
  const context = fixture();
  const recent = recentDocuments(context);
  const write = context.globalState.update;
  context.globalState.update = async () => {
    throw new Error("offline");
  };
  await recent.record("a", night);
  context.globalState.update = write;
  await recent.record("a", hall);
  await recent.record("a", { kind: "dashboard", id: "../private" });
  assert.deepEqual(recent.list("a"), [hall]);
  const [key] = context.values.keys();
  context.values.set(key, [
    null,
    { ...hall, text: "private" },
    hall,
    { kind: "script", id: "automation.hall" },
    night,
  ]);
  assert.deepEqual(recent.list("a"), [hall, night]);
  context.values.set(key, "corrupt");
  assert.deepEqual(recent.list("a"), []);
});
