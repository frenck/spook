import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { CancellationToken, InputBoxOptions } from "vscode";

import type { Address } from "../../src/connection/home.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(
    `export const workspace = {}, window = {}, env = {}, Uri = { parse: value => value };
    export class CancellationTokenSource {
      token = { onCancellationRequested: fn => { this.listener = fn } };
      cancel() { this.listener?.() }
      dispose() { this.listener = undefined }
    }`,
  );
const { workspace, window, env } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { studioSignIn } =
  await import("../../src/desktop/studio-sign-in.ts").finally(() =>
    hooks.deregister(),
  );

const home = "https://home.example.test/" as Address;
const token = "header.payload.signature";

function fixture(choice = "Paste Access Token") {
  const calls: string[] = [];
  const controller = new AbortController();
  const during = { choice: () => {}, input: () => {} };
  workspace.isTrusted = true;
  window.showErrorMessage = async () => {
    calls.push("error");
  };
  window.showWarningMessage = async (...args: unknown[]) => {
    calls.push("choice");
    const button = args.find(
      (item) => (item as { title?: string }).title === choice,
    );
    assert.ok(button);
    during.choice();
    return button;
  };
  window.showInputBox = async (options: InputBoxOptions) => {
    calls.push("input");
    assert.equal(options.password, true);
    during.input();
    return "  " + token + "  ";
  };
  return { calls, controller, during };
}

test("a trusted HTTPS home accepts a trimmed token after explicit consent", async () => {
  const { calls } = fixture();
  assert.equal(await studioSignIn(home), token);
  assert.deepEqual(calls, ["choice", "input"]);
});

test("an already cancelled sign-in opens no prompt", async () => {
  const { calls, controller } = fixture();
  controller.abort();
  assert.equal(await studioSignIn(home, controller.signal), undefined);
  assert.deepEqual(calls, []);
});

test("aborting sign-in closes a pending password prompt without user input", async () => {
  const { controller, calls } = fixture();
  window.showInputBox = (
    options: InputBoxOptions,
    cancellation: CancellationToken,
  ) => {
    assert.equal(options.password, true);
    const pending = new Promise<undefined>((resolve) => {
      cancellation.onCancellationRequested(() => {
        calls.push("closed");
        resolve(undefined);
      });
    });
    controller.abort();
    return pending;
  };
  assert.equal(await studioSignIn(home, controller.signal), undefined);
  assert.deepEqual(calls, ["choice", "closed"]);
});

test("untrusted workspaces and HTTP homes never request a token", async () => {
  for (const trusted of [false, true]) {
    const { calls } = fixture();
    workspace.isTrusted = trusted;
    const url = trusted ? ("http://home.example.test/" as Address) : home;
    assert.equal(await studioSignIn(url), undefined);
    assert.deepEqual(calls, ["error"]);
  }
});

test("cancel or lose trust while choosing or entering a token", async () => {
  for (const step of ["choice", "input"] as const) {
    for (const cancel of [true, false]) {
      const { calls, controller, during } = fixture();
      during[step] = () => {
        if (cancel) controller.abort();
        else workspace.isTrusted = false;
      };
      assert.equal(await studioSignIn(home, controller.signal), undefined);
      assert.deepEqual(
        calls,
        step === "choice" ? ["choice"] : ["choice", "input"],
      );
    }
  }
});

test("cancelling while opening the security page skips token entry", async () => {
  const { calls, controller } = fixture("Open Security Page");
  env.openExternal = async (url: string) => {
    calls.push("open");
    assert.equal(url, home + "profile/security");
    controller.abort();
    return true;
  };
  assert.equal(await studioSignIn(home, controller.signal), undefined);
  assert.deepEqual(calls, ["choice", "open"]);
});
