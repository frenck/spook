import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { linkedName, messageLink } from "../../message-link.ts";
import { recordingHome } from "./fixtures.ts";

const listen = () => ({ dispose() {} });
const { commands, window } = fakeVscode({
  workspace: {
    textDocuments: [],
    onDidOpenTextDocument: listen,
    onDidChangeTextDocument: listen,
    onWillSaveTextDocument: listen,
    onDidSaveTextDocument: listen,
  },
  window: {
    withProgress: (_, run) => run({}, { onCancellationRequested() {} }),
  },
});

const { registerOperations } =
  await import("../../../src/editor/operations/operations.ts");

const noFiles = { folder: () => undefined, project: async () => undefined };

async function check(code: string, mode = "accept") {
  const { remote } = recordingHome(() => {
    throw Object.assign(new Error("private server detail"), { code });
  });
  remote.name = linkedName;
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
    async (target) => {
      assert.equal(target, remote);
      opened++;
      if (mode === "failed") throw new Error("private refresh detail");
    },
    async () => undefined,
    () => undefined,
    noFiles,
  );
  await run();
  assert.ok(messages.length);
  assert.doesNotMatch(messages.join(" "), /private/);
  assert.match(messages[0], /^Lamp/);
  assert.doesNotMatch(messages[0], messageLink);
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
    const { remote, calls } = recordingHome(() => ({
      automation: { reload: {} },
      script: { reload: {} },
      homeassistant: { reload_all: {} },
    }));
    let run!: () => Promise<void>;
    commands.registerCommand = (id: string, fn: typeof run) => {
      if (id === "spook.reloadHome") run = fn;
    };
    const editor = {
      document: fakeDocument("script:\n  hall:\n    sequence: []\n"),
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
      async () => {},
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
      () => undefined,
      noFiles,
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
