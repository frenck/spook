import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument, Uri, WorkspaceFolder } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
  export const Uri = { joinPath: (root, ...parts) => ({
    ...root, path: [root.path, ...parts].join("/"),
    toString() { return this.scheme + "://" + this.authority + this.path }
  }) };
`);
const { workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { configurationProjects } =
  await import("../../../src/editor/configuration/workspace.ts");
hooks.deregister();

test("a directory include leaves documents in ESPHome language mode to ESPHome", async () => {
  const folder = { uri: { path: "/home", scheme: "file" } };
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => folder;
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Uri) {
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["packages", 2],
          ]
        : [["porch.yaml", 1]];
    },
    async stat() {
      return { type: 1, size: 100 };
    },
    async readFile({ path }: Uri) {
      return new TextEncoder().encode(
        path.endsWith("configuration.yaml")
          ? "homeassistant:\n  packages: !include_dir_named packages"
          : "esphome:\n  name: porch",
      );
    },
  };
  const projects = configurationProjects();
  function doc(languageId: string) {
    return {
      uri: { path: "/home/packages/porch.yaml", scheme: "file" },
      languageId,
      version: 1,
    } as TextDocument;
  }
  assert.equal((await projects.get(doc("yaml")))?.path, "packages/porch.yaml");
  assert.equal(await projects.get(doc("esphome")), undefined);
  assert.ok(await projects.get(doc("spook-yaml")));
  projects.dispose();
});

function nested() {
  function uri(path: string) {
    return {
      path,
      scheme: "vscode-remote",
      authority: "ssh-remote+studio",
      toString() {
        return "vscode-remote://ssh-remote+studio" + path;
      },
    } as Uri;
  }
  const parent = { uri: uri("/home") } as WorkspaceFolder;
  const child = { uri: uri("/home/child") } as WorkspaceFolder;
  const roots = [parent];
  const accessed: string[] = [];
  workspace.isTrusted = true;
  workspace.workspaceFolders = roots;
  workspace.getWorkspaceFolder = (target: Uri) =>
    roots.find(
      ({ uri }) =>
        target.path === uri.path || target.path.startsWith(uri.path + "/"),
    );
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Uri) {
      accessed.push(path);
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["child", 2],
          ]
        : [
            ["configuration.yaml", 1],
            ["automations.yaml", 1],
          ];
    },
    async stat({ path }: Uri) {
      accessed.push(path);
      return { type: 1, size: 100 };
    },
    async readFile({ path }: Uri) {
      accessed.push(path);
      return new TextEncoder().encode(
        path === "/home/configuration.yaml"
          ? "automation: !include child/automations.yaml"
          : path.endsWith("configuration.yaml")
            ? "automation: !include automations.yaml"
            : path.endsWith("secrets.yaml")
              ? "key: private"
              : "[]",
      );
    },
  };
  return {
    projects: configurationProjects(),
    parent,
    child,
    accessed,
    mount() {
      roots.unshift(child);
    },
    doc: {
      uri: uri("/home/child/automations.yaml"),
      version: 1,
    } as TextDocument,
  };
}

test("retry a failed remote root listing without waiting for a file change", async () => {
  const { projects, parent } = nested();
  const list = workspace.fs.readDirectory;
  let attempts = 0;
  workspace.fs.readDirectory = async (uri: Uri) => {
    if (uri.path === parent.uri.path && ++attempts === 1)
      throw new Error("Remote disconnected");
    return list(uri);
  };
  assert.equal(await projects.forFolder(parent), undefined);
  const recovered = await projects.forFolder(parent);
  assert.ok(recovered);
  assert.ok(recovered.data.links.has("child/automations.yaml"));
  assert.equal((await projects.forFolder(parent))?.data, recovered.data);
  assert.equal(attempts, 2);
  projects.dispose();
});

test("a parent cannot index, list or look up secrets in a nested remote root", async () => {
  const { projects, parent, child, accessed, mount, doc } = nested();
  mount();
  const project = await projects.forFolder(parent);
  assert.ok(project);
  assert.deepEqual([...project.data.links.keys()], ["configuration.yaml"]);
  const secrets = await project.secrets.get("child/automations.yaml");
  assert.ok(secrets.incomplete);
  assert.equal(secrets.keys.size, 0);
  assert.ok(!accessed.some((path) => path.startsWith("/home/child")));
  assert.equal((await projects.get(doc))?.folder, child);
  projects.dispose();
});

test("adding a nested root invalidates previous links, reads and cached secret names", async () => {
  const { projects, parent, mount, doc } = nested();
  const source = await projects.get(doc);
  assert.ok(source);
  assert.equal(source.folder, parent);
  assert.ok((await source.secrets()).keys.has("key"));
  mount();
  assert.equal(source.current(), false);
  assert.equal((await source.secrets()).keys.size, 0);
  await assert.rejects(source.data.readSource(source.path));
  const updated = await projects.forFolder(parent);
  assert.ok(updated);
  assert.equal(updated.data.links.has(source.path), false);
  projects.dispose();
});

test("discard a remote response if its file changed workspace ownership during the read", async () => {
  const { projects, parent, mount } = nested();
  const read = workspace.fs.readFile;
  workspace.fs.readFile = async (uri: Uri) => {
    const bytes = await read(uri);
    if (uri.path.endsWith("automations.yaml")) mount();
    return bytes;
  };
  assert.equal(await projects.forFolder(parent), undefined);
  projects.dispose();
});

test("closing a dirty include during indexing cannot put discarded text back in the cache", async () => {
  const { projects, parent, doc } = nested();
  workspace.textDocuments = [
    {
      ...doc,
      isDirty: true,
      getText() {
        queueMicrotask(() => {
          workspace.textDocuments = [];
          projects.edit(parent, doc.uri);
        });
        return "- alias: Unsaved\n  actions: !include unsaved.yaml";
      },
    },
  ];
  assert.equal(await projects.forFolder(parent), undefined);
  const reopened = await projects.get(doc);
  assert.ok(reopened);
  assert.equal(await reopened.data.readSource(reopened.path), "[]");
  assert.deepEqual(reopened.links, []);
  projects.dispose();
});

test("a document opened while a remote read is pending supplies the indexed YAML", async () => {
  const { projects, doc } = nested();
  const read = workspace.fs.readFile;
  workspace.fs.readFile = async (uri: Uri) => {
    const bytes = await read(uri);
    if (uri.path.endsWith("automations.yaml"))
      workspace.textDocuments = [
        { ...doc, getText: () => "- actions: !include current.yaml" },
      ];
    return bytes;
  };
  const source = await projects.get(doc);
  assert.ok(source);
  assert.deepEqual(
    source.links.map((link) => link.path),
    ["current.yaml"],
  );
  projects.dispose();
});
