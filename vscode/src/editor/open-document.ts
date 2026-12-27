import { type Uri, workspace } from "vscode";

// VS Code keeps a closed document in its list for a moment.
export function openDocument(uri: Uri | string) {
  return workspace.textDocuments.find(
    (doc) => !doc.isClosed && doc.uri.toString() === uri.toString(),
  );
}
