import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri } from "vscode";

import type { Draft } from "../../../src/editor/drafts/draft.ts";
import type { SearchFile } from "../../../src/editor/search/home-search.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const workspace={textDocuments:[]};
export class Location {constructor(uri, range){this.uri=uri;this.range=range}}
export class Range {constructor(line,start,last,end){this.start={line,character:start};this.end={line:last,character:end}}}
`);
const { workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { managedLocations } =
  await import("../../../src/editor/search/reference-locations.ts");
hooks.deregister();

const home = "https://home.example/";
function file(key: string): SearchFile {
  return {
    key,
    ref: { kind: "script", id: "script." + key },
    text: "alias: 👻\nentity_id: light.hall",
  };
}
function hit(file: SearchFile) {
  return { file, match: { line: 1, start: 11, end: 21, preview: file.text } };
}
function uri(key: string) {
  return { scheme: "spook", toString: () => "spook://home/" + key } as Uri;
}

test("resolve recovered addresses once per file and preserve match order", async () => {
  workspace.textDocuments = [];
  const one = file("one"),
    two = file("two");
  one.local = { home, id: "saved", ref: one.ref, key: one.key, dirty: true };
  const calls: string[] = [];
  const result = await managedLocations(
    home,
    [hit(one), hit(two), hit(one)],
    () => undefined,
    async (address, ref, key, local) => {
      assert.equal(address, home);
      assert.equal(ref.id, "script." + key);
      assert.equal(local, key === "one" ? one.local : undefined);
      calls.push(key);
      return uri(key);
    },
    () => true,
  );
  assert.deepEqual(calls, ["one", "two"]);
  assert.ok(result && !result.truncated);
  assert.deepEqual(
    result.locations.map((item) => item.uri.toString()),
    ["one", "two", "one"].map((key) => uri(key).toString()),
  );
  assert.deepEqual(result.locations[0].range.start, { line: 1, character: 11 });
  assert.deepEqual(result.locations[0].range.end, { line: 1, character: 21 });
});

test("recheck all buffers after resolving addresses and omit stale ranges", async () => {
  for (const change of ["edited", "closed", "home", "kind", "key", "none"]) {
    const one = file("one"),
      two = file("two");
    const doc = { uri: uri(one.key), isClosed: false, getText: () => one.text };
    workspace.textDocuments = [doc];
    const draft = { home, key: one.key, kind: one.ref.kind };
    const result = await managedLocations(
      home,
      [hit(one), hit(two)],
      () => draft as Draft,
      async (_home, _ref, key) => {
        if (key === two.key) {
          if (change === "edited") doc.getText = () => "changed";
          if (change === "closed") doc.isClosed = true;
          if (change === "home") draft.home = "https://other.example/";
          if (change === "kind") draft.kind = "automation";
          if (change === "key") draft.key = "replacement";
        }
        return uri(key);
      },
      () => true,
    );
    assert.ok(result);
    assert.equal(result.truncated, change !== "none", change);
    assert.equal(result.locations.length, change === "none" ? 2 : 1, change);
    assert.equal(
      result.locations.at(-1)?.uri.toString(),
      uri(two.key).toString(),
    );
  }
});

test("drop unresolved and colliding addresses without losing independent matches", async () => {
  workspace.textDocuments = [];
  const missing = file("missing");
  let failures = 0;
  const result = await managedLocations(
    home,
    [missing, missing, file("old"), file("new"), file("good")].map(hit),
    () => undefined,
    async (_home, _ref, key) => {
      if (key === "missing") {
        failures++;
        throw new Error("gone");
      }
      return uri(key === "good" ? key : "shared");
    },
    () => true,
  );
  assert.equal(failures, 1);
  assert.equal(result?.truncated, true);
  assert.deepEqual(
    result?.locations.map((item) => item.uri.toString()),
    [uri("good").toString()],
  );
});

test("stop before and after each asynchronous lookup on cancellation", async () => {
  workspace.textDocuments = [];
  for (const validInitially of [true, false]) {
    let valid = validInitially,
      calls = 0;
    const result = await managedLocations(
      home,
      [hit(file("one")), hit(file("two"))],
      () => undefined,
      async (_home, _ref, key) => {
        calls++;
        valid = false;
        return uri(key);
      },
      () => valid,
    );
    assert.equal(result, undefined);
    assert.equal(calls, Number(validInitially));
  }
});
