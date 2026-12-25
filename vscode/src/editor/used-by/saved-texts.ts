import {
  type Disposable,
  type TextDocument,
  TextDocumentSaveReason,
  workspace,
} from "vscode";

// A folder in the browser does not have to be made of files on this computer, so
// what counts is that it is open in VS Code, not how its files are reached.
function watched({ uri }: TextDocument) {
  return (
    /\.(ya?ml|jinja)$/i.test(uri.path) && !!workspace.getWorkspaceFolder(uri)
  );
}

// The text of every open file from before its changes. Saving moves it along,
// but only a save by hand: with a save after every pause, a warning about the
// change would be gone before it can be read.
export function savedTexts(): Disposable & {
  get(doc: TextDocument): Promise<string | undefined>;
} {
  const texts = new Map<string, string>();
  const asked = new WeakSet<TextDocument>();
  // What the last change of a clean file replaced.
  const replaced = new WeakMap<TextDocument, string>();

  function keep(doc: TextDocument) {
    if (watched(doc) && !doc.isDirty)
      texts.set(doc.uri.toString(), doc.getText());
  }

  workspace.textDocuments.forEach(keep);
  const listeners = [
    workspace.onDidOpenTextDocument(keep),
    // VS Code tells about the first edit before it says that the file has unsaved
    // changes. Until then it looks like a file that changed on disk.
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const key = document.uri.toString();
      const before = replaced.get(document);
      replaced.delete(document);
      if (contentChanges.length) {
        const known = texts.get(key);
        if (!document.isDirty && known !== undefined)
          replaced.set(document, known);
        keep(document);
      } else if (document.isDirty && before !== undefined) {
        texts.set(key, before);
      }
    }),
    workspace.onWillSaveTextDocument(({ document, reason }) => {
      if (reason === TextDocumentSaveReason.Manual) asked.add(document);
    }),
    workspace.onDidSaveTextDocument((doc) => {
      if (asked.delete(doc)) keep(doc);
    }),
    workspace.onDidCloseTextDocument(({ uri }) => {
      texts.delete(uri.toString());
    }),
  ];

  return {
    async get(doc) {
      const key = doc.uri.toString();
      if (!watched(doc)) return;
      if (!texts.has(key)) {
        // VS Code brought this one back with changes that are not saved yet.
        const bytes = await workspace.fs.readFile(doc.uri).then(
          (value) => value,
          () => undefined,
        );
        if (bytes && !texts.has(key) && !doc.isClosed)
          texts.set(key, new TextDecoder().decode(bytes));
      }
      return texts.get(key);
    },
    dispose() {
      for (const listener of listeners) listener.dispose();
    },
  };
}
