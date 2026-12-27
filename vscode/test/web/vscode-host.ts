import type { ExtensionContext } from "vscode";

import { fakeVscode } from "../fake-vscode.ts";
import { CancellationTokenSource } from "../vscode.ts";

// A stand-in for the editor, just enough for the web sign-in. It calls whatever
// the current test put in `host`.
type Disposable = { dispose(): void };
type UriHandler = { handleUri(uri: { path: string; query: string }): void };

export type Host = {
  context: ExtensionContext;
  handler?: UriHandler;
  opened: string[];
  warnings: string[];
  errors: string[];
  titles: string[];
  inputs: {
    validate?: (value: string) => string | undefined;
    closed: boolean;
  }[];
  resolved: string;
  warningChoice?: string;
  tokenInput?: string | Promise<string>;
  openExternal: (target: unknown) => boolean;
  cancel: () => void;
};

let host: Host;
fakeVscode({
  env: {
    uriScheme: "vscode",
    asExternalUri: async () => ({ toString: () => host.resolved }),
    openExternal: async (target) => host.openExternal(target),
  },
  window: {
    registerUriHandler(handler) {
      host.handler = handler;
      return { dispose() {} };
    },
    showErrorMessage: async (message) => void host.errors.push(message),
    async showWarningMessage(message) {
      host.warnings.push(message);
      return host.warningChoice;
    },
    async showInputBox({ validateInput }, cancellation) {
      const input = { validate: validateInput, closed: false };
      cancellation.onCancellationRequested(() => (input.closed = true));
      host.inputs.push(input);
      return host.tokenInput;
    },
    async withProgress({ title }, task) {
      host.titles.push(title);
      const cancellation = new CancellationTokenSource();
      host.cancel = () => cancellation.cancel();
      return task({}, cancellation.token);
    },
  },
  // As it was given, so a test can compare the whole address.
  Uri: { parse: String },
});

export const callbackAddress =
  "https://vscode.dev/callback?vscode-reqid=1c8d6a4e-5b0f-4c1e-9d3a-7f2b8e6a4c10&vscode-scheme=vscode&vscode-authority=frenck.spook&vscode-path=/callback";

export function createHost(): Host {
  const subscriptions: Disposable[] = [];
  host = {
    context: {
      subscriptions,
      extension: { id: "frenck.spook" },
    } as unknown as ExtensionContext,
    opened: [],
    warnings: [],
    errors: [],
    titles: [],
    inputs: [],
    resolved: callbackAddress,
    openExternal(target) {
      host.opened.push(String(target));
      return true;
    },
    cancel() {},
  };

  return host;
}

export function disposeAll(host: Host) {
  for (const subscription of host.context.subscriptions) subscription.dispose();
}

export const { registerWebSignIn } = await import("../../src/web/sign-in.ts");
