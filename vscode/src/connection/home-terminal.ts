import { commands, type ExtensionContext, window } from "vscode";

import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";
import { t } from "../i18n.ts";
import type { ConnectionHost } from "./host.ts";
import type { Remote } from "./session.ts";

// A terminal in the home. Only a desktop can open one, and the others say so.
export function registerHomeTerminal(
  context: ExtensionContext,
  { registerTerminal }: Pick<ConnectionHost, "registerTerminal">,
  current: () => Remote | undefined,
  startup: () => Promise<unknown>,
  folder?: HomeWorkspace,
) {
  const terminal = registerTerminal?.(context, current, startup);

  // The key that shows the terminal in VS Code is for the home whose folder this
  // is. Only a connection tells whether that home has one. If not, the key does
  // what it always does.
  async function usualKey() {
    if (!current()) await startup();
    const remote = current();
    if (remote && !(remote.supervisor && remote.home === folder?.home))
      return commands.executeCommand(
        "workbench.action.terminal.toggleTerminal",
      );
    return terminal?.open();
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.openHomeTerminal",
      (from?: { usualKey?: boolean }) =>
        from?.usualKey ? usualKey() : terminal?.open(),
    ),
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
