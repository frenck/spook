import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, workspace = {}, window = {};
  export const FileType = { Directory: 2, File: 1 };
  export const FileChangeType = { Created: 1, Deleted: 3 };
  export const FileSystemError = {
    FileNotFound: () => new Error("Missing"),
    Unavailable: (message) => new Error(message),
  };
  export const languages = {
    registerWorkspaceSymbolProvider(provider) {
      this.provider = provider;
      return { dispose() {} };
    }
  };
  export const Uri = { joinPath: (uri,...parts) => ({...uri, path:[uri.path, ...parts].join("/")}) };
  export const SymbolKind = { File: 0 };
  export class SymbolInformation { constructor(name) { this.name = name; } }
  export class Location {}
  export class Position {}
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { workspaceFiles } =
  await import("../../../src/editor/workspace/workspace-files.ts");
hooks.deregister();

test("mounted scenes use negotiated listings, workspace symbols and root change events", async (t) => {
  const root = { scheme: "spook", authority: "mounted", path: "/house" } as Uri;
  const home = "https://house.example/";
  const changes: string[] = [];
  const files = workspaceFiles({ root, home }, undefined, (events) =>
    changes.push(...events.map(({ uri }) => uri.path)),
  );
  t.after(() => files.dispose());
  const requests: unknown[][] = [];
  const scene = { kind: "scene", id: "scene.evening", key: "key" };
  function remote(supported: boolean) {
    return {
      home,
      address: home,
      client: {
        result: {
          capabilities: supported
            ? ["editor.files", "scene.open"]
            : ["editor.files"],
        },
        async subscribe() {},
        async request(...args: unknown[]) {
          requests.push(args);
          return supported ? [scene] : [];
        },
      },
    } as unknown as Remote;
  }
  const uri = (name: string) => ({ ...root, path: root.path + name }) as Uri;
  const directories = async () =>
    (await files.readDirectory(root)).map(([name]) => name);
  const original = ["automations", "scripts", "dashboards"];
  files.update(remote(false));
  assert.deepEqual(await directories(), original);
  assert.equal(files.directory(uri("/scenes")), false);
  assert.deepEqual(await files.readDirectory(uri("/automations")), []);
  assert.deepEqual(requests, [["spook/editor/files"]]);
  files.update(remote(true));
  assert.deepEqual(changes, ["/house/scenes"]);
  assert.deepEqual(await directories(), [...original, "scenes"]);
  assert.equal(files.directory(uri("/scenes")), true);
  assert.deepEqual(await files.readDirectory(uri("/scenes")), [
    ["scene.evening.yaml", 1],
  ]);
  assert.equal(
    (await files.entry(uri("/scenes/scene.evening.yaml"))).key,
    scene.key,
  );
  const hits = await languages.provider.provideWorkspaceSymbols("evening", {
    isCancellationRequested: false,
  });
  assert.equal(hits[0].name, "scene.evening.yaml");
  assert.deepEqual(requests, [
    ["spook/editor/files"],
    ["spook/editor/files", { include_scenes: true }],
  ]);
  const before = changes.slice();
  files.update(undefined);
  assert.deepEqual(changes, before);
  assert.equal(files.directory(uri("/scenes")), true);
  files.update(remote(false));
  assert.deepEqual(await directories(), original);
  await assert.rejects(files.readDirectory(uri("/scenes")), /Missing/);
  await assert.rejects(
    files.entry(uri("/scenes/scene.evening.yaml")),
    /Missing/,
  );
});

test("a catalog invalidated during its first request retries before listing", async (t) => {
  const root = { scheme: "spook", authority: "mounted", path: "/house" } as Uri;
  const home = "https://house.example/";
  const files = workspaceFiles({ root, home }, undefined, () => {});
  t.after(() => files.dispose());
  let invalidate: () => void;
  let calls = 0;
  files.update({
    home,
    address: home,
    client: {
      result: { capabilities: ["editor.files"] },
      async subscribe(_cmd: string, _params: unknown, listener: () => void) {
        invalidate = listener;
      },
      async request() {
        if (++calls === 1) {
          invalidate();
          return [];
        }
        return [{ kind: "automation", id: "automation.hall", key: "42" }];
      },
    },
  } as unknown as Remote);
  assert.deepEqual(
    await files.readDirectory({ ...root, path: "/house/automations" } as Uri),
    [["hall.yaml", 1]],
  );
  assert.equal(calls, 2);
});

test("a folder says why its items cannot be listed instead of looking empty", async (t) => {
  const root = { scheme: "spook", authority: "mounted", path: "/house" } as Uri;
  const home = "https://house.example/";
  const files = workspaceFiles({ root, home }, undefined, () => {});
  t.after(() => files.dispose());
  files.update({
    home,
    address: home,
    client: {
      result: { capabilities: ["editor.files"] },
      async subscribe() {},
      request: async () => [
        { kind: "automation", unreadable: "not_editable" },
        { kind: "script", unreadable: "storage_error" },
      ],
    },
  } as unknown as Remote);
  const folder = (name: string) => ({ ...root, path: "/house/" + name }) as Uri;
  await assert.rejects(
    files.readDirectory(folder("automations")),
    /automations\.yaml.*unique ID/,
  );
  await assert.rejects(files.readDirectory(folder("scripts")), /logs/);
  assert.deepEqual(await files.readDirectory(folder("dashboards")), []);
});
