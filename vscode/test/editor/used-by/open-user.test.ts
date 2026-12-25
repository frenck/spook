import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import type { User } from "../../../src/editor/used-by/count.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export class Range { constructor(start, end) { this.start = start; this.end = end; } }
  export const Uri = { parse: (text) => text };
  export const said = [];
  export const shown = [];
  export const commands = { executeCommand: async () => {} };
  export const workspace = {
    textDocuments: [],
    openTextDocument: async (uri) => ({ uri, positionAt: (at) => at }),
  };
  export const window = {
    showTextDocument: async ({ uri }, { selection }) => { shown.push([uri, selection.start]); },
    showInformationMessage: async (text) => { said.push(text); },
  };
`);
const host = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { userOpener } = await import("../../../src/editor/used-by/open-user.ts");
hooks.deregister();

const target = {
  kind: "script" as const,
  script: { action: "script.hall", entity: "script.hall" },
};
const ref = { kind: "automation" as const, id: "automation.one" };
const inHome: User = {
  kind: "automation",
  key: "one",
  name: "One",
  start: 3,
  place: { ref, key: "one" },
};

test("goes to the place where it is used, wherever that is now", async () => {
  const text = "alias: One\nactions:\n  - action: script.hall\n";
  const loaded: unknown[] = [];
  const remote = { home: "https://home.test/", name: "Home" } as Remote;
  const state = {
    remote: remote as Remote | undefined,
    away: undefined as object | undefined,
  };
  const open = userOpener({
    current: () => state.remote,
    away: () => state.away as never,
    lookup: () => undefined,
    openReference: async () =>
      ({
        uri: "draft",
        getText: () => text,
        positionAt: (at: number) => at,
      }) as never,
    openLoaded: async (_, ref, key) => void loaded.push([ref, key]),
  });

  await open(inHome, target);
  await open(
    { ...inHome, place: { uri: "file:///a.yaml", path: "a.yaml" } },
    target,
  );
  assert.deepEqual(host.shown, [
    ["draft", text.indexOf("script.hall")],
    ["file:///a.yaml", 3],
  ]);
  await open(
    { ...inHome, place: { entity: "automation.yaml", key: "x" } },
    target,
  );
  assert.deepEqual(loaded, [
    [{ kind: "automation", id: "automation.yaml" }, "x"],
  ]);

  state.remote = undefined;
  state.away = { home: "https://home.test/", name: "Home" };
  await open(inHome, target);
  await open({ ...inHome, place: { entity: "automation.yaml" } }, target);
  assert.equal(host.said.length, 2);
  assert.equal(host.shown.length, 2);
});

test("the draft of another home with the same key is not the one", async () => {
  host.shown.length = 0;
  const draft = (uri: string, home: string) => ({
    uri,
    draft: { home, key: "one", kind: "automation" },
    getText: () => "alias: One\n",
    positionAt: (at: number) => at,
  });
  const drafts = [draft("draft of a", "a"), draft("draft of b", "b")];
  host.workspace.textDocuments.push(...drafts);
  const state = { home: "b" as string | undefined };
  const open = userOpener({
    current: () => (state.home ? { home: state.home } : undefined) as Remote,
    away: () => (state.home ? undefined : { home: "a" }) as never,
    lookup: (uri) =>
      drafts.find((doc) => doc.uri === (uri as never))?.draft as never,
    openReference: async () => assert.fail("it is open already"),
    openLoaded: async () => {},
  });

  await open(inHome, target);
  state.home = undefined;
  await open(inHome, target);
  assert.deepEqual(
    host.shown.map(([uri]: [string]) => uri),
    ["draft of b", "draft of a"],
  );
  host.workspace.textDocuments.length = 0;
});
