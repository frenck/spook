import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

const api =
  "data:text/javascript,export const commands={},extensions={},window={}";
const { commands, extensions, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerConfigHelperHint } =
  await import("../../../src/editor/configuration/config-helper.ts");
hooks.deregister();

function host({ installed = true, recognized = true, answer = "" } = {}) {
  const messages: string[] = [];
  const executed: unknown[][] = [];
  const kept = new Map<string, unknown>();
  let change: ((editor: unknown) => void) | undefined;
  extensions.getExtension = (id: string) => {
    assert.equal(id, "keesschollaart.vscode-home-assistant");
    return installed ? {} : undefined;
  };
  commands.executeCommand = async (...args: unknown[]) => executed.push(args);
  window.activeTextEditor = undefined;
  window.onDidChangeActiveTextEditor = (fn: typeof change) => (change = fn);
  window.showInformationMessage = async (text: string, button: string) => {
    messages.push(text);
    return answer === button ? button : undefined;
  };
  const context = {
    subscriptions: [],
    globalState: {
      get: (key: string) => kept.get(key),
      update: async (key: string, value: unknown) => kept.set(key, value),
    },
  } as unknown as ExtensionContext;
  const start = () => registerConfigHelperHint(context, async () => recognized);
  start();
  return {
    messages,
    executed,
    async open(languageId: string) {
      window.activeTextEditor = { document: { languageId } };
      change?.(window.activeTextEditor);
      await settle();
    },
    // Another window, or this one tomorrow.
    again() {
      change = undefined;
      start();
    },
  };
}

test("the hint comes once, when both check the same file", async () => {
  const h = host({ answer: "Show in Extensions" });
  await h.open("yaml");
  assert.deepEqual(h.messages, []);
  await h.open("home-assistant");
  assert.equal(h.messages.length, 1);
  assert.match(h.messages[0], /disable Config Helper for this workspace/);
  assert.deepEqual(h.executed, [
    ["workbench.extensions.search", "@id:keesschollaart.vscode-home-assistant"],
  ]);
  await h.open("home-assistant");
  h.again();
  await h.open("home-assistant");
  assert.equal(h.messages.length, 1);
});

test("no hint without Config Helper, or for a file only Config Helper checks", async () => {
  for (const setup of [{ installed: false }, { recognized: false }]) {
    const h = host(setup);
    await h.open("home-assistant");
    assert.deepEqual(h.messages, []);
  }
});

test("reading the hint changes nothing by itself", async () => {
  const h = host();
  await h.open("home-assistant");
  assert.equal(h.messages.length, 1);
  assert.deepEqual(h.executed, []);
});
