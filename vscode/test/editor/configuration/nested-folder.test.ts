import assert from "node:assert/strict";
import test from "node:test";

import type { Uri as Resource } from "vscode";

import { fakeVscode } from "../../fake-vscode.ts";

const { workspace, Uri } = fakeVscode();

const { configurationParent } =
  await import("../../../src/editor/configuration/nested-folder.ts");

function fixture(scheme = "file", authority = "") {
  const path = "/repo/homes/hall/configuration.yaml";
  const uri = Uri.from({ scheme, authority, path });
  const root = { uri: Uri.from({ scheme, authority, path: "/repo" }) };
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
      Uri.from({ scheme, authority, path: "/repo/homes/hall" }),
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
      await configurationParent(Uri.file("/repo/" + path)),
      undefined,
    );
  }
  assert.equal(
    await configurationParent(Uri.file("/repo2/home/configuration.yaml")),
    undefined,
  );
  for (const change of [
    { query: "x" },
    { fragment: "x" },
    { authority: "other" },
    { scheme: "vscode-remote" },
  ])
    assert.equal(
      await configurationParent(Uri.file(uri.path).with(change)),
      undefined,
    );
  workspace.workspaceFolders.push({ uri: Uri.file("/repo/homes/hall/") });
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
      workspace.getWorkspaceFolder = () => ({ uri: Uri.file("/repo/homes") });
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
