import { Range, type TextDocumentShowOptions } from "vscode";

// VS Code goes to the first change by itself. When that is further down, the
// summary is out of sight. With the cursor on the first line it stays there.
export const fromTheTop = (): TextDocumentShowOptions => ({
  selection: new Range(0, 0, 0, 0),
});
