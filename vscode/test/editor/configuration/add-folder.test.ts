import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const env = {uiKind:1}, UIKind = {Web:2}; export const commands = {}, window = {}, workspace = {};
  export const Disposable = {from(...items) {return {dispose(){for(const item of items)item.dispose()}}}};
  export const Uri = {joinPath(uri, part) {return new URL(part + "/", uri.toString() + "/").href.replace(/\\/$/, "")}};
  export function configurationParent(uri) { return workspace.parent(uri) }
`);
const { env, commands, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode" || name === "./nested-folder.ts"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerConfigurationFolder } =
  await import("../../../src/editor/configuration/add-folder.ts");
hooks.deregister();

function fixture() {
  env.uiKind = 1;
  workspace.workspaceFile = undefined;
  const parent = "file:///repo/config";
  const doc = {
    uri: {
      scheme: "file",
      path: "/repo/config/configuration.yaml",
      toString: () => parent + "/configuration.yaml",
    },
    version: 1,
    isClosed: false,
  };
  const calls: unknown[][] = [];
  const prompts: string[] = [];
  const errors: string[] = [];
  const state = {
    nested: false,
    accept: true,
    valid: true,
    added: true,
    checks: 0,
    onConfirm() {},
    onRecheck() {},
  };
  window.activeTextEditor = { document: doc };
  window.showInformationMessage = async (
    _message: string,
    options?: { modal: boolean; detail: string },
    add?: string,
  ) => {
    if (!options) return;
    assert.equal(options.modal, true);
    prompts.push(options.detail);
    state.onConfirm();
    return state.accept ? add : undefined;
  };
  window.showErrorMessage = (message: string) => errors.push(message);
  workspace.workspaceFolders = [
    { uri: "file:///repo" },
    { uri: "file:///other" },
  ];
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => workspace.workspaceFolders[0];
  const listen = (key: string) => (fn: () => void) => {
    workspace[key] = fn;
    return {
      dispose() {
        delete workspace[key];
      },
    };
  };
  window.onDidChangeActiveTextEditor = listen("editor");
  workspace.onDidChangeWorkspaceFolders = listen("folders");
  workspace.onDidGrantWorkspaceTrust = listen("trust");
  commands.executeCommand = (id: string, key: string, value: boolean) => {
    assert.equal(id, "setContext");
    assert.equal(key, "spook.nestedConfiguration");
    state.nested = value;
  };
  workspace.parent = async (uri: typeof doc.uri) => {
    assert.equal(uri, doc.uri);
    if (++state.checks === 2) state.onRecheck();
    return state.valid ? parent : undefined;
  };
  workspace.updateWorkspaceFolders = (...args: unknown[]) => {
    calls.push(args);
    return state.added;
  };
  let run!: () => Promise<void>;
  commands.registerCommand = (id: string, handler: typeof run) => {
    assert.equal(id, "spook.addConfigurationFolder");
    run = handler;
    return { dispose() {} };
  };
  const registration = registerConfigurationFolder();
  return { registration, state, doc, parent, calls, prompts, errors, run };
}

test("confirm the exact root, explain draft isolation and append without removing existing folders", async () => {
  const h = fixture();
  await h.run();
  assert.equal(h.state.checks, 2);
  assert.deepEqual(h.calls, [[2, 0, { uri: h.parent }]]);
  assert.ok(h.prompts[0].includes(h.parent));
  assert.match(h.prompts[0], /multi-root workspace/);
  assert.match(h.prompts[0], /drafts stay with the original workspace/);
  assert.match(h.prompts[0], /Link .*separately/);
  assert.deepEqual(h.errors, []);
});

test("do not offer untrusted, invalid or already added folders", async () => {
  for (const reason of ["trust", "invalid", "duplicate"]) {
    const h = fixture();
    if (reason === "trust") workspace.isTrusted = false;
    if (reason === "invalid") h.state.valid = false;
    if (reason === "duplicate")
      workspace.workspaceFolders.push({ uri: h.parent });
    await h.run();
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.prompts, []);
    if (reason === "trust") assert.equal(h.state.checks, 0);
  }
});

test("cancel or invalidate a pending add on document, trust, folder or filesystem changes", async () => {
  for (const reason of [
    "cancel",
    "edit",
    "close",
    "switch",
    "trust",
    "roots",
    "missing",
  ]) {
    const h = fixture();
    h.state.onConfirm = () => {
      if (reason === "cancel") h.state.accept = false;
      if (reason === "edit") h.doc.version++;
      if (reason === "close") h.doc.isClosed = true;
      if (reason === "roots")
        workspace.workspaceFolders = [
          { uri: "file:///repo" },
          { uri: "file:///new" },
        ];
      if (reason === "missing") h.state.valid = false;
    };
    h.state.onRecheck = () => {
      if (reason === "trust") workspace.isTrusted = false;
      if (reason === "switch")
        window.activeTextEditor = { document: { ...h.doc } };
    };
    await h.run();
    assert.equal(h.prompts.length, 1);
    assert.deepEqual(h.calls, [], reason);
  }
});

test("report a rejected workspace change without retrying", async () => {
  const h = fixture();
  h.state.added = false;
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(h.errors.length, 1);
});

test("the editor title follows nested files, roots and trust without filesystem calls", () => {
  const h = fixture();
  assert.ok(h.state.nested);
  workspace.isTrusted = false;
  workspace.editor();
  assert.equal(h.state.nested, false);
  workspace.isTrusted = true;
  workspace.trust();
  assert.ok(h.state.nested);
  workspace.workspaceFolders.unshift({ uri: h.parent });
  workspace.folders();
  assert.equal(h.state.nested, false);
  workspace.workspaceFolders.shift();
  workspace.folders();
  assert.ok(h.state.nested);
  window.activeTextEditor = {
    document: { uri: { scheme: "file", path: "/repo/config/script.yaml" } },
  };
  workspace.editor();
  assert.equal(h.state.nested, false);
  assert.equal(h.state.checks, 0);
  h.registration.dispose();
  assert.equal(workspace.editor, undefined);
});

test("a browser confirms replacing the folder unless the workspace is already saved", async () => {
  const h = fixture();
  env.uiKind = 2;
  workspace.workspaceFolders.pop();
  const opens: unknown[][] = [];
  commands.executeCommand = (...args: unknown[]) => opens.push(args);
  await h.run();
  assert.match(h.prompts[0], /current folder/);
  assert.deepEqual(opens, [
    ["vscode.openFolder", h.parent, { forceReuseWindow: true }],
  ]);
  assert.deepEqual(h.calls, []);
  workspace.workspaceFile = "house.code-workspace";
  await h.run();
  assert.deepEqual(h.calls, [[1, 0, { uri: h.parent }]]);
});
