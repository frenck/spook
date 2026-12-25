import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri as Resource } from "vscode";

import { project } from "../../../../src/editor/configuration/project.ts";
import type { ConfigurationSource } from "../../../../src/editor/configuration/workspace.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
  export class Uri {
    scheme = "file";
    constructor(path) { this.path = path }
    static joinPath(root,...parts) { return new Uri([root.path,...parts].join("/")) }
    toString() { return this.scheme + ":" + this.path }
  }
`);
const { workspace, Uri } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { localLinks } =
  await import("../../../../src/editor/dashboards/editing/local-links.ts");
hooks.deregister();

const path = "/rooms-board/kitchen";
const link = `views:
  - subview: true
    back_path: '${path}?room=1'
    cards:
      - type: button
        tap_action: {action: navigate, navigation_path: ${path}}
`;

async function fixture() {
  const files: Record<string, string> = {
    "configuration.yaml": `lovelace:
  dashboards:
    rooms-board: {mode: yaml, filename: rooms.yaml}
    first-board: {mode: yaml, filename: panels/first.yaml}
    other-board: {mode: yaml, filename: other.yaml}
    last-board: {mode: yaml, filename: last.yaml}
    private-board: {mode: yaml, filename: secrets.yaml}
automation: !include rules.yaml
`,
    "rooms.yaml": link.replace(
      "subview: true",
      "subview: true\n    path: kitchen",
    ),
    "panels/first.yaml": link,
    "other.yaml": link.replaceAll(path, path + "-extra"),
    "last.yaml": link,
    "rules.yaml": link,
    "secrets.yaml": link,
    "undeclared.yaml": link,
  };
  const data = await project({
    async list(dir) {
      if (dir === "panels") return [{ name: "first.yaml", directory: false }];
      return [
        { name: "panels", directory: true },
        ...Object.keys(files)
          .filter((name) => !name.includes("/"))
          .map((name) => ({ name, directory: false })),
      ];
    },
    async read(file) {
      assert.notEqual(file, "secrets.yaml");
      return files[file];
    },
  });
  const folder = { uri: new Uri("/config") };
  const opened: string[] = [];
  const docs = Object.fromEntries(
    Object.keys(files).map((file) => [
      file,
      {
        uri: new Uri("/config/" + file),
        version: 1,
        isClosed: false,
        getText: () => files[file],
      },
    ]),
  );
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => folder;
  workspace.fs = {
    async stat(uri: Resource) {
      return { type: uri.path.endsWith(".yaml") ? 1 : 2 };
    },
  };
  workspace.openTextDocument = async (uri: Resource) => {
    const file = uri.path.slice("/config/".length);
    opened.push(file);
    return docs[file];
  };
  let valid = true;
  const source = {
    folder,
    data,
    path: "rooms.yaml",
    current: () => valid,
  } as ConfigurationSource;
  return {
    data,
    files,
    docs,
    opened,
    invalidate() {
      valid = false;
    },
    run: (route = path, current = () => true) =>
      localLinks(source, route, current),
  };
}

test("open each other declared dashboard with exact links once, including query strings", async () => {
  const h = await fixture();
  const result = await h.run();
  assert.deepEqual(h.opened, ["panels/first.yaml", "last.yaml"]);
  assert.equal(result.length, 2);
  assert.equal(result[0], h.docs["panels/first.yaml"]);
  assert.equal(result[1], h.docs["last.yaml"]);
});

test("reject incomplete, stale or unrelated source indexes before opening documents", async () => {
  const h = await fixture();
  await assert.rejects(h.run("/other-board/kitchen"));
  await assert.rejects(h.run(path, () => false));
  workspace.isTrusted = false;
  await assert.rejects(h.run());
  workspace.isTrusted = true;
  h.data.limited = true;
  await assert.rejects(h.run(), /scan/);
  h.data.limited = false;
  h.invalidate();
  await assert.rejects(h.run());
  assert.deepEqual(h.opened, []);
});

test("refuse a nested workspace or a replaced dashboard directory", async () => {
  const h = await fixture();
  const owner = workspace.getWorkspaceFolder;
  workspace.getWorkspaceFolder = (uri: Resource) =>
    uri.path.includes("/panels/")
      ? { uri: new Uri("/config/panels") }
      : owner(uri);
  await assert.rejects(h.run());
  workspace.getWorkspaceFolder = owner;
  workspace.fs.stat = async (uri: Resource) => ({
    type: uri.path.endsWith("/panels") ? 66 : 2,
  });
  await assert.rejects(h.run());
  assert.deepEqual(h.opened, []);
});

test("reject shifted, removed, added or retargeted links in opened buffers", async () => {
  for (const changed of [
    "# shifted\n" + link,
    "views: []",
    link + `  - {subview: true, back_path: ${path}}\n`,
    link.replace("kitchen", "bedroom"),
  ]) {
    const h = await fixture();
    h.files["last.yaml"] = changed;
    await assert.rejects(h.run(), /changed/);
  }
});

test("discard the entire result when an earlier buffer or project changes during open", async () => {
  for (const reason of ["version", "closed", "project"]) {
    const h = await fixture();
    const open = workspace.openTextDocument;
    workspace.openTextDocument = async (uri: Resource) => {
      if (uri.path.endsWith("last.yaml")) {
        const first = h.docs["panels/first.yaml"];
        if (reason === "version") first.version++;
        if (reason === "closed") first.isClosed = true;
        if (reason === "project") h.invalidate();
      }
      return open(uri);
    };
    await assert.rejects(h.run(), /changed/);
  }
});
