import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type {
  ExtensionContext,
  Uri as Resource,
  WorkspaceFolder,
} from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import {
  type DocumentKind,
  Draft,
} from "../../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment = { Left: 1 };
  export const commands = { registerCommand(id, run) { this[id] = run } };
  export const window = {}, workspace = {};
  export class Uri {
    constructor(path, scheme = "file") {
      this.path = path;
      this.scheme = scheme;
      this.authority = this.query = this.fragment = "";
    }
  }
`);
const { commands, window, workspace, Uri } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerCompetingEdits } =
  await import("../../../../src/editor/configuration/source/competing.ts");
hooks.deregister();

const home = "https://home.example/";
function managed(kind: DocumentKind, address = home) {
  return new Draft(
    address,
    { kind, id: kind + ".hall" },
    {
      key: "private-key",
      ownership: "managed",
      revision: "a",
      config: { alias: "Private YAML" },
    },
  );
}

function fixture(path = "automations.yaml") {
  let remote: Remote | undefined = { home, name: "House" } as Remote;
  const folder = { uri: new Uri("/config"), name: "config" } as WorkspaceFolder;
  const linked = new Set([folder]);
  const file = {
    uri: new Uri("/config/" + path),
    isDirty: true,
    isClosed: false,
  };
  const draft = managed("automation");
  const buffer = {
    uri: new Uri("/draft.yaml", "spook"),
    isDirty: false,
    isClosed: false,
  };
  const shown: unknown[] = [];
  const status = {
    accessibilityInformation: { label: "" },
    visible: false,
    command: "",
    tooltip: "",
    show() {
      this.visible = true;
    },
    hide() {
      this.visible = false;
    },
  };
  const idle = () => ({ dispose() {} });
  Object.assign(window, {
    activeTextEditor: { document: file },
    createStatusBarItem: () => status,
    onDidChangeActiveTextEditor: idle,
    showTextDocument: async (doc: unknown) => shown.push(doc),
  });
  Object.assign(workspace, {
    isTrusted: true,
    workspaceFolders: [folder],
    textDocuments: [file, buffer],
    getWorkspaceFolder: (uri: Resource) =>
      uri.scheme === "file" ? folder : undefined,
    onDidOpenTextDocument: idle,
    onDidChangeTextDocument: idle,
    onDidCloseTextDocument: idle,
    onDidSaveTextDocument: idle,
    onDidChangeWorkspaceFolders: idle,
  });
  const guard = registerCompetingEdits(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    (root) => linked.has(root),
    {
      lookup: (uri) => (uri === buffer.uri ? draft : undefined),
      onDraftChange: idle,
    },
  );
  return {
    ...guard,
    file,
    draft,
    buffer,
    status,
    shown,
    unlink: () => linked.clear(),
    reconnect: () => {
      remote = { home, name: "House" } as Remote;
    },
    disconnect: () => {
      remote = undefined;
    },
  };
}

function blocked(h: ReturnType<typeof fixture>, draft: Draft) {
  try {
    h.beforeWrite(draft);
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.ok("code" in error && error.code === "linked_file_dirty");
    assert.ok("review" in error && typeof error.review === "function");
    assert.doesNotMatch(error.message, /private-key|Private YAML/);
    return error.review;
  }
  assert.fail("Expected the dirty linked file to block the managed write");
}

test("dirty root automations, scripts and scenes block matching writes and offer the original buffer for review", async () => {
  for (const kind of ["automation", "script", "scene"] as const) {
    const h = fixture(kind + "s.yaml");
    const review = blocked(h, managed(kind));
    assert.deepEqual(h.shown, []);
    await review();
    assert.deepEqual(h.shown, [h.file]);
  }
});

test("only dirty files in trusted folders linked to this home and kind block writes", () => {
  for (const path of [
    "nested/automations.yaml",
    "automation.yaml",
    "scripts.yaml",
  ]) {
    const h = fixture(path);
    h.beforeWrite(h.draft);
  }
  const h = fixture();
  h.beforeWrite(managed("dashboard"));
  h.beforeWrite(managed("automation", "https://other.example/"));
  h.file.isDirty = false;
  h.beforeWrite(h.draft);
  h.file.isDirty = true;
  workspace.isTrusted = false;
  h.beforeWrite(h.draft);
  workspace.isTrusted = true;
  h.unlink();
  h.beforeWrite(h.draft);
});

test("review rechecks the connection, trust, folder link and open dirty buffer", async () => {
  for (const reason of [
    "disconnect",
    "reconnect",
    "unlink",
    "trust",
    "closed",
    "saved",
  ]) {
    const h = fixture();
    const review = blocked(h, h.draft);
    if (reason === "disconnect") h.disconnect();
    if (reason === "reconnect") h.reconnect();
    if (reason === "unlink") h.unlink();
    if (reason === "trust") workspace.isTrusted = false;
    if (reason === "closed") {
      h.file.isClosed = true;
      workspace.textDocuments = [h.buffer];
    }
    if (reason === "saved") h.file.isDirty = false;
    await review();
    assert.deepEqual(h.shown, [], reason);
  }
});

test("the linked file offers Local Drafts for unsaved and locally saved managed changes", () => {
  const h = fixture();
  h.file.isDirty = false;
  h.refresh();
  assert.equal(h.status.visible, false);
  h.buffer.isDirty = true;
  h.refresh();
  assert.equal(h.status.visible, true);
  assert.equal(h.status.command, "spook.localDrafts");
  assert.equal(
    h.status.accessibilityInformation.label,
    "Pending automation edit, Home Assistant rewrites this file when you publish a managed draft. Review local drafts before editing here.",
  );
  assert.match(h.status.tooltip, /automation\.hall/);
  assert.doesNotMatch(h.status.tooltip, /private-key|Private YAML/);
  h.buffer.isDirty = false;
  h.draft.text = "alias: Edited\n";
  h.refresh();
  assert.equal(h.status.visible, true);
  window.activeTextEditor = { document: h.buffer };
  h.refresh();
  assert.equal(h.status.visible, false);
  window.activeTextEditor = { document: h.file };
  h.refresh();
  assert.equal(h.status.visible, true);
  h.unlink();
  h.refresh();
  assert.equal(h.status.visible, false);
});

test("the managed draft offers the linked file for review only while it is dirty", async () => {
  const h = fixture();
  window.activeTextEditor = { document: h.buffer };
  h.refresh();
  assert.equal(h.status.visible, true);
  assert.equal(h.status.command, "spook.reviewLinkedFile");
  assert.equal(
    h.status.accessibilityInformation.label,
    "Unsaved automations.yaml, Review the linked file. Save or revert its edits before publishing this draft to Home Assistant.",
  );
  await commands["spook.reviewLinkedFile"]();
  assert.deepEqual(h.shown, [h.file]);
  h.file.isDirty = false;
  h.refresh();
  assert.equal(h.status.visible, false);
  await commands["spook.reviewLinkedFile"]();
  assert.equal(h.shown.length, 1);
});
