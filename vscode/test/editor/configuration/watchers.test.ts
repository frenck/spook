import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { TextDocument, WorkspaceFolder } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, window = {}, FileType = { File: 1 }, FileChangeType = { Changed: 1, Created: 2, Deleted: 3 };
  export const Uri = { joinPath: (uri, name) => uri + "/" + name };
  export class RelativePattern {
    constructor(folder, pattern) { this.folder = folder; this.pattern = pattern }
  }
`);
const { workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { configurationBuffers, configurationWatchers } =
  await import("../../../src/editor/configuration/watchers.ts");
hooks.deregister();

const yaml = "**/*.{yaml,yml}";
const root = "configuration.yaml";

function folder(name: string, scheme = "file") {
  return { name, uri: { scheme, toString: () => name } };
}

function host() {
  const active = new Map<string, Map<string, (uri: string) => void>>();
  const files = new Set<string>();
  const changed: string[] = [];
  const created: string[] = [];
  workspace.isTrusted = true;
  workspace.workspaceFolders = [folder("home")];
  workspace.fs = {
    async stat(path: string) {
      if (!files.has(path)) throw Error("missing");
      return { type: 1 };
    },
  };
  workspace.getWorkspaceFolder = (uri: string) =>
    workspace.workspaceFolders.find((item: WorkspaceFolder) =>
      uri.startsWith(item.name + "/"),
    );
  workspace.createFileSystemWatcher = ({
    folder,
    pattern,
  }: {
    folder: WorkspaceFolder;
    pattern: string;
  }) => {
    const key = folder.name + "/" + pattern;
    assert.ok(!active.has(key));
    const listeners = new Map<string, (uri: string) => void>();
    active.set(key, listeners);
    const on = (event: string) => (fn: (uri: string) => void) =>
      listeners.set(event, fn);
    return {
      onDidCreate: on("create"),
      onDidChange: on("change"),
      onDidDelete: on("delete"),
      dispose: () => active.delete(key),
    };
  };
  return {
    active,
    files,
    changed,
    created,
    start: () =>
      configurationWatchers(
        yaml,
        (uri) => changed.push(uri.toString()),
        (folder) => created.push(folder.name),
      ),
    fire(pattern: string, event: string, file = root) {
      active.get("home/" + pattern)!.get(event)!("home/" + file);
    },
  };
}

test("only trusted configuration roots get recursive YAML watches", async () => {
  const { active, files, start } = host();
  workspace.isTrusted = false;
  workspace.workspaceFolders = [
    folder("remote", "vscode-remote"),
    folder("other"),
    folder("managed", "spook"),
    folder("mounted", "spook-config"),
    { name: "query", uri: { scheme: "file", query: "x" } },
  ];
  files.add("remote/configuration.yaml");
  const watchers = start();
  assert.equal(active.size, 0);
  workspace.isTrusted = true;
  watchers.refresh();
  await tick();
  assert.deepEqual(
    [...active.keys()],
    ["remote/" + root, "other/" + root, "remote/" + yaml],
  );
  workspace.workspaceFolders = [folder("other")];
  watchers.refresh();
  assert.deepEqual([...active.keys()], ["other/" + root]);
  watchers.dispose();
  assert.equal(active.size, 0);
});

test("creating and deleting configuration.yaml changes the scope and reports each event once", async () => {
  const { active, files, start, fire, created, changed } = host();
  const watchers = start();
  await tick();
  files.add("home/configuration.yaml");
  fire(root, "create");
  await tick();
  fire(yaml, "change", "scripts.yaml");
  fire(root, "change");
  fire(yaml, "change");
  files.clear();
  fire(yaml, "delete");
  fire(root, "delete");
  await tick();
  assert.deepEqual([...active.keys()], ["home/" + root]);
  assert.deepEqual(created, ["home"]);
  assert.deepEqual(changed, [
    "home/configuration.yaml",
    "home/scripts.yaml",
    "home/configuration.yaml",
    "home/configuration.yaml",
  ]);
  watchers.dispose();
});

test("late file checks cannot restore disposed watchers", async () => {
  const { active, files, start } = host();
  files.add("home/configuration.yaml");
  const watchers = start();
  watchers.dispose();
  await tick();
  assert.equal(active.size, 0);
});

test("closing untouched mounted documents preserves the project, discarding edits invalidates it", () => {
  const document = (scheme = "spook-config", isDirty = false) =>
    ({ uri: { scheme }, isDirty }) as TextDocument;
  workspace.textDocuments = [document("spook-config", true)];
  const changes: string[] = [];
  const buffers = configurationBuffers((uri) => {
    changes.push(uri.scheme);
  });
  for (let i = 0; i < 32; i++) buffers.close(document());
  assert.deepEqual(changes, []);
  const edited = document();
  buffers.edit(edited);
  buffers.close(edited);
  workspace.textDocuments[0].isDirty = false;
  buffers.close(workspace.textDocuments[0]);
  buffers.close(document("spook-config", true));
  buffers.close(document("file"));
  assert.deepEqual(changes, [...Array(4).fill("spook-config"), "file"]);
  workspace.textDocuments = [];
});
