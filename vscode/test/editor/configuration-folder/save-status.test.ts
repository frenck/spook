import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { fakeVscode } from "../../fake-vscode.ts";
import { fakeStatusBarItem } from "../../status-bar-item.ts";

function uri(path: string) {
  return { path, toString: () => "file://" + path };
}
const { window, workspace } = fakeVscode();

const { studioSaveStatus } =
  await import("../../../src/editor/configuration-folder/save-status.ts");

type Folder = { uri: { path: string } };

async function host(files: Record<string, unknown> = {}) {
  const listeners: Record<string, (event?: unknown) => void> = {};
  const present = new Set(["/config/configuration.yaml"]);
  const status = fakeStatusBarItem();
  window.activeTextEditor = undefined;
  window.createStatusBarItem = () => status;
  window.onDidChangeActiveTextEditor = (fn: () => void) =>
    (listeners.editor = fn);
  workspace.onDidChangeConfiguration = (fn: () => void) =>
    (listeners.settings = fn);
  workspace.onDidChangeWorkspaceFolders = (fn: () => void) =>
    (listeners.folders = fn);
  workspace.workspaceFolders = [
    { uri: uri("/config") },
    { uri: uri("/notes") },
  ];
  workspace.getWorkspaceFolder = ({ path }: { path: string }) =>
    workspace.workspaceFolders.find((folder: Folder) =>
      path.startsWith(folder.uri.path + "/"),
    );
  workspace.fs = {
    async stat({ path }: { path: string }) {
      if (!present.has(path)) throw new Error("missing");
    },
  };
  workspace.getConfiguration = () => ({
    get: (key: string, fallback: unknown) => files[key] ?? fallback,
  });
  studioSaveStatus({ subscriptions: [] });
  await setImmediate();
  return {
    status,
    files,
    present,
    listeners,
    open(path?: string) {
      window.activeTextEditor = path && { document: { uri: uri(path) } };
      listeners.editor();
    },
  };
}

test("a file of the home says where a save goes, before anybody connects", async () => {
  const h = await host({ autoSave: "afterDelay" });
  assert.equal(h.status.visible, false);
  h.open("/config/automations.yaml");
  assert.equal(h.status.visible, true);
  assert.equal(h.status.text, "$(cloud-upload) Auto Save → your home");
  assert.match(h.status.tooltip, /Save and Auto Save write this file there/);
  assert.equal(h.status.accessibilityInformation.label, h.status.tooltip);

  h.open("/notes/list.yaml");
  assert.equal(h.status.visible, false);
  h.open("/config/scripts.yaml");
  assert.equal(h.status.visible, true);
  h.open();
  assert.equal(h.status.visible, false);
});

test("turning Auto Save off changes the text at once", async () => {
  const h = await host({ autoSave: "afterDelay" });
  h.open("/config/automations.yaml");
  h.files.autoSave = "off";
  h.listeners.settings({ affectsConfiguration: () => true });
  assert.equal(h.status.text, "$(cloud-upload) Save → your home");
  assert.doesNotMatch(h.status.tooltip, /Auto Save/);
});

test("a folder added later counts once it has a configuration", async () => {
  const h = await host();
  workspace.workspaceFolders.push({ uri: uri("/second") });
  h.present.add("/second/configuration.yaml");
  h.open("/second/scenes.yaml");
  assert.equal(h.status.visible, false);
  h.listeners.folders();
  await setImmediate();
  assert.equal(h.status.visible, true);
});
