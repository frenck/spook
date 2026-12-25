import assert from "node:assert/strict";
import test from "node:test";
import type { Memento } from "vscode";
import { homeURL } from "../src/connection/home.ts";
import {
  forgetJoined,
  joinedHomes,
  rememberJoined,
} from "../src/connection/joined.ts";
import { entityWatches } from "../src/editor/explore/tree/watch.ts";
import { recentDocuments } from "../src/editor/workspace/recent.ts";
import { writeDown } from "../src/written.ts";

const local = homeURL("http://home.local:8123/");
const outside = homeURL("https://home.example.com/");
const cabin = homeURL("https://cabin.example.com/");
const lake = homeURL("https://lake.example.com/");

// VS Code, when the write before this one comes back while it is on its way:
// everything is as it was, once for every key.
function forgetful(entries: Record<string, unknown> = {}, times = 1) {
  const values = new Map(Object.entries(entries));
  const lost = new Map<string, number>();
  const state = {
    get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
    async update(key: string, value: unknown) {
      const before = values.get(key);
      values.set(key, value);
      const count = lost.get(key) ?? 0;
      if (count === times) return;
      lost.set(key, count + 1);
      await Promise.resolve();
      values.set(key, before);
    },
  } as unknown as Pick<Memento, "get" | "update">;
  return state;
}

test("a change VS Code dropped is made again, on what is there by then", async () => {
  const state = forgetful({ list: ["one"] });
  await writeDown<string[]>(state, "list", (now = []) => [...now, "two"]);
  assert.deepEqual(state.get("list"), ["one", "two"]);
});

test("a change that never stays is not taken for done", async () => {
  const state = forgetful({}, Infinity);
  await assert.rejects(writeDown(state, "list", () => ["one"]));
  await assert.rejects(rememberJoined(state, local, outside));
});

test("joined homes, and what was pinned and watched there, survive that", async () => {
  const hall = { kind: "automation", id: "automation.hall" } as const;
  const state = forgetful({
    ["spook.pinnedDocuments:" + local]: [hall],
    ["spook.watch:" + local]: ["light.hall"],
  });
  await rememberJoined(state, local, outside);
  assert.deepEqual(joinedHomes(state), { [local]: outside });

  const recent = recentDocuments({ globalState: state } as never);
  await recent.adopt(local, outside);
  assert.deepEqual(recent.pins(outside), [hall]);

  await entityWatches(state).adopt(local, outside);
  assert.deepEqual(state.get("spook.watch:" + outside), ["light.hall"]);
});

test("forgetting a home keeps what another window joined meanwhile", async () => {
  const values = new Map<string, unknown>();
  let meanwhile: object | undefined;
  const state = {
    get: (key: string) => values.get(key),
    async update(key: string, value: unknown) {
      values.set(key, value);
      if (!meanwhile) return;
      // What the other window wrote takes the place of this.
      values.set(key, meanwhile);
      meanwhile = undefined;
    },
  } as unknown as Pick<Memento, "get" | "update">;
  await rememberJoined(state, local, outside);

  meanwhile = { [local]: outside, [cabin]: lake };
  await forgetJoined(state, outside);
  assert.deepEqual(joinedHomes(state), { [cabin]: lake });
});
