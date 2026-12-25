import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri as Resource } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
  export class Uri {
    constructor(path,scheme="file",authority="") { Object.assign(this,{path,scheme,authority}) }
    static joinPath(root,...parts) {
      return new Uri([root.path.replace(/\\/$/,""),...parts].join("/"),root.scheme,root.authority)
    }
    toString() { return this.scheme + "://" + this.authority + this.path }
  }
`);
const { workspace, Uri } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { configurationParent } =
  await import("../../../src/editor/configuration/nested-folder.ts");
hooks.deregister();

function fixture(scheme = "file", authority = "") {
  const path = "/repo/homes/hall/configuration.yaml";
  const uri = new Uri(path, scheme, authority);
  const root = { uri: new Uri("/repo", scheme, authority) };
  const calls: string[] = [];
  workspace.isTrusted = true;
  workspace.workspaceFolders = [root];
  workspace.getWorkspaceFolder = () => root;
  workspace.fs = {
    async stat(target: Resource) {
      calls.push(target.path);
      return { type: target.path === path ? 1 : 2 };
    },
  };
  return { root, uri, calls };
}

test("only stat directories below the owning root and the selected file", async () => {
  for (const [scheme, authority] of [
    ["file", ""],
    ["vscode-remote", "ssh-remote+hall"],
  ]) {
    const { uri, calls } = fixture(scheme, authority);
    assert.deepEqual(
      await configurationParent(uri),
      new Uri("/repo/homes/hall", scheme, authority),
    );
    assert.deepEqual(calls, ["/repo/homes", "/repo/homes/hall", uri.path]);
  }
});

test("reject unsafe paths, existing roots and stale ownership before reading", async () => {
  const { uri, calls, root } = fixture();
  for (const path of [
    "configuration.yaml",
    "x/configuration.yml",
    "x/Configuration.yaml",
    "../configuration.yaml",
    "x/../configuration.yaml",
    ".hidden/configuration.yaml",
    "x//configuration.yaml",
    "%2e%2e/configuration.yaml",
    "x\\y/configuration.yaml",
  ]) {
    assert.equal(
      await configurationParent(new Uri("/repo/" + path)),
      undefined,
    );
  }
  assert.equal(
    await configurationParent(new Uri("/repo2/home/configuration.yaml")),
    undefined,
  );
  for (const change of [
    { query: "x" },
    { fragment: "x" },
    { authority: "other" },
    { scheme: "vscode-remote" },
  ])
    assert.equal(
      await configurationParent(Object.assign(new Uri(uri.path), change)),
      undefined,
    );
  workspace.workspaceFolders.push({ uri: new Uri("/repo/homes/hall/") });
  assert.equal(await configurationParent(uri), undefined);
  workspace.workspaceFolders = [root];
  workspace.isTrusted = false;
  assert.equal(await configurationParent(uri), undefined);
  assert.deepEqual(calls, []);
  const managed = fixture("spook");
  assert.equal(await configurationParent(managed.uri), undefined);
  assert.deepEqual(managed.calls, []);
});

test("stop at symlinks, missing files and workspace changes during inspection", async () => {
  for (const [index, type] of [
    [1, 66],
    [2, 66],
    [2, 1],
    [3, 65],
    [3, 2],
    [3, 0],
  ]) {
    const { uri, calls } = fixture();
    const stat = workspace.fs.stat;
    workspace.fs.stat = async (target: Resource) => {
      const result = await stat(target);
      if (calls.length !== index) return result;
      if (!type) throw Error("missing");
      return { type };
    };
    assert.equal(await configurationParent(uri), undefined);
    assert.equal(calls.length, index);
  }
  for (const stale of [
    () => {
      workspace.isTrusted = false;
    },
    () => {
      workspace.workspaceFolders = [];
    },
    () => {
      workspace.getWorkspaceFolder = () => ({ uri: new Uri("/repo/homes") });
    },
  ]) {
    const { uri, calls } = fixture();
    const stat = workspace.fs.stat;
    workspace.fs.stat = async (target: Resource) => {
      stale();
      return stat(target);
    };
    assert.equal(await configurationParent(uri), undefined);
    assert.equal(calls.length, 1);
  }
});
