import { commands, Disposable } from "vscode";

// VS Code only reads the shortTitle of a command in toolbars. A context menu
// always shows the title, which is long for people who search the palette. These
// two do the same as the command behind them, with a name for the menus.
const shortNames = {
  "spook.whereUsed": "spook.entityReferences",
  "spook.showEntityRuns": "spook.entityRuns",
};

export function registerMenuNames() {
  return Disposable.from(
    ...Object.entries(shortNames).map(([short, command]) =>
      commands.registerCommand(short, (...args: unknown[]) =>
        commands.executeCommand(command, ...args),
      ),
    ),
  );
}
