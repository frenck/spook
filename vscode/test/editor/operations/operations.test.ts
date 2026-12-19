import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import { fakeRemote } from "./fixtures.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, workspace = { textDocuments: [] };
  export const ProgressLocation = {}, QuickPickItemKind = {};
  export const window = {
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
