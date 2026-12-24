import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import type { ExtensionContext } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment={Left:1}, window={}, workspace={};
  export const Uri={joinPath:(base,path)=>uri(base.path+"/"+path)};
  export function uri(path){return {path,toString:()=>"file://"+path}}
`);
const { uri, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { studioSaveStatus } =
  await import("../../../src/editor/configuration-folder/save-status.ts");
hooks.deregister();

type Folder = { uri: { path: string } };

async function host(files: Record<string, unknown> = {}) {
  const listeners: Record<string, (event?: unknown) => void> = {};
  const present = new Set(["/config/configuration.yaml"]);
  const status = {
    text: "",
    tooltip: "",
    visible: false,
    accessibilityInformation: { label: "" },
    show() {
      status.visible = true;
    },
    hide() {
      status.visible = false;
    },
  };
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
  studioSaveStatus({ subscriptions: [] } as unknown as ExtensionContext);
  await settle();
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
  await settle();
  assert.equal(h.status.visible, true);
});
