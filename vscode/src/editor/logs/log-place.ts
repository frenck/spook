import {
  Position,
  Range,
  Selection,
  type TextDocument,
  type TextEditor,
  TextEditorRevealType,
  workspace,
} from "vscode";

// Longer than VS Code ever needs, so nothing waits forever.
const patience = 5000;

// Puts a line at the top, or goes to the end of the log.
export function goTo(editor: TextEditor, line?: number) {
  const { lineCount } = editor.document;
  const position = new Position(line ?? lineCount - 1, 0);
  const { AtTop, Default } = TextEditorRevealType;
  editor.selection = new Selection(position, position);
  editor.revealRange(
    new Range(position, position),
    line === undefined ? Default : AtTop,
  );
}

// Where the start of a log is in the text with the earlier lines. The first of
// `older` says that there are more, and one line can be in a log many times.
export function lineOfStart(older: string, newer: string) {
  const start = older.split("\n", 21).slice(1).join("\n");
  const found = newer.indexOf("\n" + start);
  if (found >= 0) return newer.slice(0, found).split("\n").length;
}

// VS Code asks for a new text by itself, and says so when it has it. This only
// listens until then, and never looks at the text.
export function textApplied(doc: TextDocument) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      listener.dispose();
      resolve();
    };
    const timer = setTimeout(done, patience);
    const listener = workspace.onDidChangeTextDocument(({ document }) => {
      if (document === doc) done();
    });
  });
}
