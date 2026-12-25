import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri as Resource, WorkspaceFolder } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, window = {}, FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
  export class Uri {
    scheme = "file";
    constructor(path) { this.path = path }
    static joinPath(root,...parts) { return new Uri([root.path,...parts].join("/")) }
    toString() { return this.scheme + ":" + this.path }
  }
  export class Range { constructor(...args) { this.values = args } }
`);
const { workspace, window, Uri } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { openReportedLocation } =
  await import("../../../src/editor/configuration/reported-location.ts");
const { configurationProjects } =
  await import("../../../src/editor/configuration/workspace.ts");
hooks.deregister();

const target = "rules/hall.yaml";
function fixture() {
  const folder = (name: string) =>
    ({ name, uri: new Uri("/" + name) }) as WorkspaceFolder;
  const house = folder("house");
  const other = folder("other");
  const linked = new Set([house]);
  const opened: string[] = [];
  const shown: unknown[] = [];
  const messages: string[] = [];
  const reads: string[] = [];
  const types = new Map<string, number>();
  let current = true;
  const projects = configurationProjects();
  workspace.isTrusted = true;
  workspace.workspaceFolders = [house, other];
  workspace.getWorkspaceFolder = (uri: Resource) =>
    workspace.workspaceFolders.find((folder: WorkspaceFolder) =>
      uri.path.startsWith(folder.uri.path + "/"),
    );
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Resource) {
      return path.endsWith("/rules")
        ? [["hall.yaml", 1]]
        : [
            ["configuration.yaml", 1],
            ["rules", 2],
            ["unused.yaml", 1],
          ];
    },
    async stat({ path }: Resource) {
      return {
        type: types.get(path) ?? (path.endsWith(".yaml") ? 1 : 2),
        size: 20,
      };
    },
    async readFile({ path }: Resource) {
      reads.push(path);
      return new TextEncoder().encode(
        path.endsWith("configuration.yaml")
          ? "automation: !include rules/hall.yaml"
          : "[]",
      );
    },
  };
  workspace.openTextDocument = async (uri: Resource) => {
    opened.push(uri.path);
    return { uri, lineCount: 1 };
  };
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showTextDocument = (
    doc: unknown,
    { selection }: { selection: { values: number[] } },
  ) => shown.push([doc, selection.values]);

  return {
    house,
    other,
    linked,
    shown,
    opened,
    messages,
    reads,
    types,
    projects,
    disconnect() {
      current = false;
    },
    open: (path = target, line = 1) =>
      openReportedLocation(
        projects,
        (folder) => linked.has(folder),
        { path, line },
        () => current,
      ),
  };
}

test("only the exact linked include opens, at the one-based line in its unsaved buffer", async () => {
  const h = fixture();
  const doc = {
    uri: new Uri("/house/" + target),
    isDirty: true,
    getText: () => "- alias: Hall\n  actions: []",
    lineCount: 2,
  };
  workspace.textDocuments = [doc];
  await h.open(target, 2);
  assert.deepEqual(h.reads, ["/house/configuration.yaml"]);
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.shown, [[doc, [1, 0, 1, 0]]]);
  await h.open(target, 3);
  assert.match(h.messages.at(-1)!, /line is outside/);
  assert.equal(h.shown.length, 1);
});

test("reject private paths, traversal, non-YAML paths and invalid lines before reading", async () => {
  const h = fixture();
  for (const path of [
    "../hall.yaml",
    "/config/rules/hall.yaml",
    "rules/../configuration.yaml",
    "rules//hall.yaml",
    "rules/.hidden.yaml",
    "rules/Secrets.yml",
    "secrets.yaml",
    "rules/%2e%2e/hall.yaml",
    "file:hall.yaml",
    "rules\\hall.yaml",
    "config.txt",
  ])
    await h.open(path);
  for (const line of [0, -1, 1.5, Infinity]) await h.open(target, line);
  workspace.isTrusted = false;
  await h.open();
  assert.match(h.messages.at(-1)!, /trusted/);
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.opened, []);
});

test("missing and ambiguous files never use a basename match or an arbitrary folder", async () => {
  const h = fixture();
  for (const path of ["hall.yaml", "rules/Hall.yaml", "unused.yaml"]) {
    await h.open(path);
    assert.match(h.messages.at(-1)!, /not part/);
  }
  h.linked.add(h.other);
  await h.open();
  assert.match(h.messages.at(-1)!, /More than one/);
  h.linked.clear();
  await h.open();
  assert.match(h.messages.at(-1)!, /Link a configuration folder/);
  assert.deepEqual(h.opened, []);
});

test("recheck cached file and directory symlinks and nested workspace ownership", async () => {
  const h = fixture();
  await h.projects.forFolder(h.house);
  h.types.set("/house", 66);
  await h.open();
  h.types.clear();
  h.types.set("/house/rules", 66);
  await h.open();
  h.types.clear();
  h.types.set("/house/" + target, 65);
  await h.open();
  h.types.clear();
  workspace.getWorkspaceFolder = () => h.other;
  await h.open();
  assert.deepEqual(h.opened, []);
  assert.equal(h.messages.length, 4);
});

test("a session, link, trust or project change during open prevents reveal", async () => {
  for (const reason of ["session", "link", "trust", "project", "new link"]) {
    const h = fixture();
    const open = workspace.openTextDocument;
    workspace.openTextDocument = async (uri: Resource) => {
      if (reason === "session") h.disconnect();
      if (reason === "link") h.linked.clear();
      if (reason === "trust") workspace.isTrusted = false;
      if (reason === "project") h.projects.invalidate(h.house);
      if (reason === "new link") h.linked.add(h.other);
      return open(uri);
    };
    await h.open();
    assert.deepEqual(h.opened, ["/house/" + target]);
    assert.deepEqual(h.shown, []);
  }
});

test("opens the root configuration at the first line", async () => {
  const h = fixture();
  await h.open("configuration.yaml");
  assert.deepEqual(h.opened, ["/house/configuration.yaml"]);
  assert.deepEqual(h.shown, [
    [{ uri: new Uri("/house/configuration.yaml"), lineCount: 1 }, [0, 0, 0, 0]],
  ]);
});

test("the migration opens the top-level http key in the current linked buffer", async () => {
  const h = fixture();
  const text = "nested:\n  http: {}\n# http:\nhttp:\n  server_port: 8123";
  const doc = {
    uri: new Uri("/house/configuration.yaml"),
    lineCount: 5,
    version: 1,
    getText: () => text,
    positionAt: (offset: number) => ({
      line: text.slice(0, offset).split("\n").length - 1,
    }),
  };
  workspace.textDocuments = [doc];
  await openReportedLocation(
    h.projects,
    (folder) => h.linked.has(folder),
    { path: "configuration.yaml", line: 1, section: "http" },
    () => true,
  );
  assert.deepEqual(h.shown, [[doc, [3, 0, 3, 0]]]);
});

test("a standalone repair ignores unrelated local projects and opens the shared URI", async () => {
  const h = fixture();
  const file = Object.assign(new Uri("/remote/configuration.yaml"), {
    scheme: "spook-config",
  });
  await openReportedLocation(
    h.projects,
    () => false,
    { path: "configuration.yaml", line: 1 },
    () => true,
    (path) => {
      assert.equal(path, "configuration.yaml");
      return file;
    },
  );
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.opened, [file.path]);
});
