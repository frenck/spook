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

test("pins are independent of recents, scoped to a home and newest pin first", async () => {
  const context = fixture();
  const recent = recentDocuments(context);
  const document = { ...hall, text: "private", label: "Family" };
  await Promise.all([
    recent.record("a", hall),
    recent.setPinned("a", document, true),
    recent.setPinned("a", night, true),
    recent.setPinned("b", night, true),
    recent.setPinned("a", hall, true),
  ]);
  assert.doesNotMatch(JSON.stringify([...context.values]), /private|Family/);
  const restored = recentDocuments(context);
  assert.deepEqual(restored.pins("a"), [night, hall]);
  assert.deepEqual(restored.pins("b"), [night]);
  assert.deepEqual(restored.pins("c"), []);
  await Promise.all([
    restored.setPinned("a", hall, false),
    restored.setPinned("a", hall, false),
    restored.setPinned("a", hall, true),
  ]);
  assert.deepEqual(restored.pins("a"), [hall, night]);
  await Promise.all([
    restored.setPinned("a", hall, false),
    restored.clearPins("a"),
  ]);
  assert.deepEqual(restored.pins("a"), []);
  assert.deepEqual(restored.pins("b"), [night]);
  assert.deepEqual(restored.list("a"), [hall]);
});

test("a full pin list rejects additions without evicting an existing pin", async () => {
  const recent = recentDocuments(fixture());
  const refs = Array.from({ length: 30 }, (_, i) => ({
    kind: "dashboard" as const,
    id: "view-" + i,
  }));
  await Promise.all(refs.map((ref) => recent.setPinned("a", ref, true)));
  await recent.setPinned("a", refs[0], true);
  await assert.rejects(recent.setPinned("a", night, true), /30/);
  assert.deepEqual(recent.pins("a"), [...refs].reverse());
  await recent.setPinned("b", night, true);
  await recent.setPinned("a", refs[0], false);
  await recent.setPinned("a", night, true);
  assert.deepEqual(recent.pins("a"), [night, ...refs.slice(1).reverse()]);
});

test("pin writes report storage errors and recover from failed writes or malformed state", async () => {
  const context = fixture();
  const recent = recentDocuments(context);
  const update = context.globalState.update;
  context.globalState.update = async () => {
    throw new Error("offline");
  };
  await assert.rejects(recent.setPinned("a", night, true), /offline/);
  await assert.rejects(recent.clearPins("a"), /offline/);
  context.globalState.update = update;
  await assert.rejects(
    recent.setPinned("a", { kind: "dashboard", id: "../private" }, true),
  );
  await recent.setPinned("a", hall, true);
  const [key] = context.values.keys();
  context.values.set(key, [
    null,
    { ...hall, text: "private" },
    hall,
    { kind: "script", id: "automation.hall" },
    night,
  ]);
  assert.deepEqual(recent.pins("a"), [hall, night]);
  context.values.set(key, "corrupt");
  await recent.setPinned("a", night, true);
  assert.deepEqual(recent.pins("a"), [night]);
});

test("desktop cleanup runs after queued editor pins even across instances", async () => {
  const context = fixture();
  const editor = recentDocuments(context);
  const desktop = recentDocuments(context);
  await Promise.all([
    editor.setPinned("a", hall, true),
    editor.setPinned("a", night, true),
    desktop.clearPins("a"),
  ]);
  assert.deepEqual(editor.pins("a"), []);
  await Promise.all([
    desktop.setPinned("b", night, true),
    editor.setPinned("b", hall, true),
  ]);
  assert.deepEqual(desktop.pins("b"), [hall, night]);
});
