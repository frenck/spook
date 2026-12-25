import { registerHooks } from "node:module";

import type { ExtensionContext } from "vscode";

// A stand-in for the editor, just enough for the web sign-in. The module the
// code imports as "vscode" calls whatever the current test put in `host`.
type Disposable = { dispose(): void };
type UriHandler = { handleUri(uri: { path: string; query: string }): void };

export type Host = {
  context: ExtensionContext;
  handler?: UriHandler;
  opened: string[];
  warnings: string[];
  errors: string[];
  inputs: { validate?: (value: string) => string | undefined }[];
  resolved: string;
  warningChoice?: string;
  tokenInput?: string;
  openExternal: (target: unknown) => boolean;
  cancel: () => void;
};

const key = "__webSignInHost";
const module =
  "data:text/javascript," +
  encodeURIComponent(`
    const host = () => globalThis.${key};
    export const env = {
      uriScheme: "vscode",
      asExternalUri: async (uri) => ({ toString: () => host().resolved }),
      openExternal: async (target) => host().openExternal(target),
    };
    export const window = {
      registerUriHandler: (handler) => { host().handler = handler; return { dispose() {} }; },
      showErrorMessage: async (message) => { host().errors.push(message); },
      showWarningMessage: async (message) => { host().warnings.push(message); return host().warningChoice; },
      showInputBox: async (options) => { host().inputs.push({ validate: options.validateInput }); return host().tokenInput; },
      withProgress: async (options, task) => {
        const listeners = [];
        host().cancel = () => listeners.forEach((listener) => listener());
        return task({}, { onCancellationRequested: (listener) => { listeners.push(listener); return { dispose() {} }; } });
      },
    };
    export const ProgressLocation = { Notification: 15 };
    export const Uri = { parse: (value) => ({ toString: () => value }) };
  `);

export const callbackAddress =
  "https://vscode.dev/callback?vscode-reqid=1c8d6a4e-5b0f-4c1e-9d3a-7f2b8e6a4c10&vscode-scheme=vscode&vscode-authority=frenck.spook&vscode-path=/callback";

export function createHost(): Host {
  const subscriptions: Disposable[] = [];
  const host: Host = {
    context: {
      subscriptions,
      extension: { id: "frenck.spook" },
    } as unknown as ExtensionContext,
    opened: [],
    warnings: [],
    errors: [],
    inputs: [],
    resolved: callbackAddress,
    openExternal(target) {
      host.opened.push(String(target));
      return true;
    },
    cancel() {},
  };
  (globalThis as Record<string, unknown>)[key] = host;

  return host;
}

export function disposeAll(host: Host) {
  for (const subscription of host.context.subscriptions) subscription.dispose();
}

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: module }
      : next(specifier, context);
  },
});
export const { registerWebSignIn } = await import("../../src/web/sign-in.ts");
hooks.deregister();
