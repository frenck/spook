import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { fakeRemote } from "./fixtures.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {isTrusted: true};
`);
const { workspace } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { folderOfHome } =
  await import("../../../src/editor/operations/home-folder.ts");
const { studioHome } = await import("../../../src/connection/home.ts");
hooks.deregister();

const home = fakeRemote().remote;
const studio = fakeRemote(undefined, studioHome).remote;

function found(
  scheme: string,
  root: string,
  remote: Remote | undefined,
  { linked = false, inStudio = false, trusted = true } = {},
) {
  const folder = {
    uri: { scheme, path: root, toString: () => scheme + "://" + root },
  };
  workspace.isTrusted = trusted;
  workspace.workspaceFolders = [folder];
  workspace.getWorkspaceFolder = () => folder;
  return (
    folderOfHome(
      { scheme, path: root + "/automations.yaml" } as never,
      remote,
      () => linked,
      inStudio,
    ) === (folder as unknown)
  );
}

test("the remote configuration of the connected home is that home", () => {
  assert.equal(found("spook-config", "/config", home, { linked: true }), true);
  assert.equal(found("spook-config", "/config", home), false);
  assert.equal(
    found("spook-config", "/config", undefined, { linked: true }),
    false,
  );
});

test("a folder on this computer never is the home, linked or not", () => {
  for (const linked of [true, false]) {
    assert.equal(found("file", "/Users/me/checkout", home, { linked }), false);
    assert.equal(found("file", "/config", home, { linked }), false);
    assert.equal(found("vscode-remote", "/config", home, { linked }), false);
  }
});

test("Studio only counts the folder of its own home", () => {
  const inStudio = true;
  assert.equal(found("file", "/config", studio, { inStudio }), true);
  assert.equal(found("file", "/config/", studio, { inStudio }), true);
  assert.equal(found("file", "/config/checkout", studio, { inStudio }), false);
  assert.equal(found("file", "/share/checkout", studio, { inStudio }), false);
  assert.equal(found("file", "/config", home, { inStudio }), false);
  assert.equal(found("file", "/config", studio), false);
});

test("a workspace that nobody trusts says nothing", () => {
  assert.equal(
    found("spook-config", "/config", home, { linked: true, trusted: false }),
    false,
  );
});
