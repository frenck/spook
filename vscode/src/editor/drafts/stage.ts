import { workspace, type TextDocument } from "vscode";

const patience = 5000;

// Writes the text of an editor to its local draft, and says whether it did.
//
// VS Code ignores a save while it prepares an Auto Save of the same document,
// and then answers that nothing was saved. That Auto Save writes the text a
// moment later, so wait for it.
export async function stage(doc: TextDocument) {
  if (await doc.save()) return true;
  if (doc.isDirty && !doc.isClosed) await nextSave(doc);

  return !doc.isDirty && !doc.isClosed;
}

function nextSave(doc: TextDocument) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      saved.dispose();
      closed.dispose();
      resolve();
    };
    const check = (changed: TextDocument) => {
      if (changed === doc) finish();
    };

    const timer = setTimeout(finish, patience);
    const saved = workspace.onDidSaveTextDocument(check);
    const closed = workspace.onDidCloseTextDocument(check);
  });
}
