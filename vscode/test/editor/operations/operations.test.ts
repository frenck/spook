import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import { fakeRemote } from "./fixtures.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  const listen = () => ({ dispose() {} });
  export const commands = {}, workspace = {
    textDocuments: [],
    onDidOpenTextDocument: listen,
    onDidChangeTextDocument: listen,
    onWillSaveTextDocument: listen,
    onDidSaveTextDocument: listen,
  };
  export const StatusBarAlignment = {}, TextDocumentSaveReason = {};
  export const Uri = {}, MarkdownString = class {}, Range = class {};
  export const ProgressLocation = {}, QuickPickItemKind = {};
  export const window = {
    createStatusBarItem: () => ({ show() {}, hide() {} }),
    withProgress: (_, run) => run({}, {onCancellationRequested() {}}),
  };
`);
const { commands, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerOperations } =
  await import("../../../src/editor/operations/operations.ts");
hooks.deregister();

async function check(code: string, mode = "accept") {
  const { remote } = fakeRemote(() => {
    throw Object.assign(new Error("private server detail"), { code });
  });
  let current = remote;
  let run!: () => Promise<void>;
  const messages: string[] = [];
  const buttons: string[] = [];
  let opened = 0;
  commands.registerCommand = (id: string, command: typeof run) => {
    if (id === "spook.checkServerConfig") run = command;
  };
  window.showErrorMessage = async (message: string, ...actions: string[]) => {
    messages.push(message);
    buttons.push(...actions);
    if (mode === "switch") current = { ...remote };
    if (mode !== "dismiss") return actions[0];
  };
  registerOperations(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    mode === "unsupported"
      ? undefined
      : async (target) => {
          assert.equal(target, remote);
          opened++;
          if (mode === "failed") throw new Error("private refresh detail");
        },
  );
  await run();
  assert.ok(messages.length);
  assert.doesNotMatch(messages.join(" "), /private/);
  return { buttons, opened, messages };
}

test("a failed server configuration check offers diagnostics only for the same session", async () => {
  for (const mode of ["accept", "switch", "dismiss", "failed"]) {
    const { buttons, opened, messages } = await check("error", mode);
    assert.deepEqual(buttons, ["Show Repairs and Logs"]);
    assert.equal(opened, mode === "accept" || mode === "failed" ? 1 : 0);
    if (mode === "failed") assert.equal(messages.length, 2);
  }
  assert.equal((await check("invalid_config")).opened, 1);
  assert.deepEqual((await check("error", "unsupported")).buttons, []);
});

test("permissions and connection failures never offer repairs", async () => {
  for (const code of [
    "unauthorized",
    "disconnected",
    "timeout",
    "negotiation_required",
  ]) {
    const { buttons, opened } = await check(code);
    assert.deepEqual(buttons, []);
    assert.equal(opened, 0);
  }
});

test("linked YAML suggests the matching service and guards it through confirmation", async () => {
  for (const mode of ["confirm", "unlink", "move", "unrelated", "manual"]) {
    const { remote, calls } = fakeRemote(() => ({
      automation: { reload: {} },
      script: { reload: {} },
      homeassistant: { reload_all: {} },
    }));
    let run!: () => Promise<void>;
    commands.registerCommand = (id: string, fn: typeof run) => {
      if (id === "spook.reloadHome") run = fn;
    };
    const editor = {
      document: {
        offsetAt: (pos: number) => pos,
        getText: () => "script:\n  hall:\n    sequence: []\n",
      },
      selection: { active: 1 },
    };
    window.activeTextEditor = editor;
    let linked = true;
    const warnings: string[] = [];
    const labels: string[] = [];
    window.showQuickPick = async (
      items: { label: string; description: string }[],
    ) => {
      labels.push(...items.map((item) => item.label));
      return items.find(
        (item) =>
          item.description ===
          (mode === "manual" ? "automation.reload" : "script.reload"),
      );
    };
    window.showWarningMessage = async (
      message: string,
      options: unknown,
      action: string,
    ) => {
      if (!options) warnings.push(message);
      if (mode === "unlink" || mode === "manual") linked = false;
      if (mode === "move") editor.selection.active = 5;
      return action;
    };
    window.showInformationMessage = () => {};
    registerOperations(
      { subscriptions: [] } as unknown as ExtensionContext,
      () => remote,
      undefined,
      async () =>
        mode === "unrelated"
          ? undefined
          : ({
              path: "configuration.yaml",
              current: () => linked,
              data: {
                links: new Map([["configuration.yaml", []]]),
                area: () => "root",
                parents: () => [],
              },
            } as unknown as import("../../../src/editor/configuration/workspace.ts").ConfigurationSource),
    );
    await run();
    const stale = mode === "unlink" || mode === "move";
    assert.equal(
      labels[0],
      mode === "unrelated" ? "Automations and scripts" : "For this YAML",
    );
    if (mode !== "unrelated") assert.equal(labels[1], "Scripts");
    assert.equal(labels.filter((label) => label === "Scripts").length, 1);
    assert.deepEqual(
      calls
        .filter((call) => call.type === "call_service")
        .map((call) => call.fields?.domain),
      stale ? [] : [mode === "manual" ? "automation" : "script"],
    );
    assert.equal(warnings.length, stale ? 1 : 0);
  }
  window.activeTextEditor = undefined;
});
