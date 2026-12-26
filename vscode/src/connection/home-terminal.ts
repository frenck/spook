import { commands, type ExtensionContext, window } from "vscode";

import { t } from "../i18n.ts";
import type { ConnectionHost } from "./host.ts";
import type { Remote } from "./session.ts";

// A terminal in the home. Only a desktop can open one, and the others say so.
export function registerHomeTerminal(
  context: ExtensionContext,
  { registerTerminal }: Pick<ConnectionHost, "registerTerminal">,
  current: () => Remote | undefined,
  startup: () => Promise<unknown>,
) {
  const terminal = registerTerminal?.(context, current, startup);
  context.subscriptions.push(
    commands.registerCommand("spook.openHomeTerminal", () => terminal?.open()),
  );
  if (window.registerTerminalProfileProvider)
    context.subscriptions.push(
      window.registerTerminalProfileProvider("spook.homeTerminal", {
        provideTerminalProfile(token) {
          if (terminal) return terminal.provide(token);
          void window.showInformationMessage(
            t(
              "Open this profile in desktop VS Code connected directly to Home Assistant.",
            ),
          );
          return undefined;
        },
      }),
    );
  return terminal;
}
