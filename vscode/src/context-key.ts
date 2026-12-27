import { commands } from "vscode";

// Something the menus, the keyboard shortcuts and the help in package.json can
// look at.
export function setContext(key: string, value: unknown) {
  return commands.executeCommand("setContext", key, value);
}
