import {
  TabInputText,
  window,
  workspace,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "./draft.ts";

// VS Code can cache a document after closing its last editor. Only retain a
// successful save's predecessor while the draft itself has an open tab.
export function previousRevisions(
  lookup: (uri: Uri) => Draft | undefined,
  changed: () => void,
) {
  function enabled() {
    return workspace.getConfiguration("spook").get("drafts.undoSave", true);
  }
  function open(uri: Uri) {
    return window.tabGroups.all.some((group) =>
      group.tabs.some(
        ({ input }) =>
          input instanceof TabInputText &&
          input.uri.toString() === uri.toString(),
      ),
    );
  }
  function clear() {
    for (const { uri } of workspace.textDocuments)
      if (uri.scheme === "spook") lookup(uri)?.forgetSuccessfulRevision();
  }
  const settings = workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("spook.drafts.undoSave") && !enabled()) {
      clear();
      changed();
    }
  });
  const tabs = window.tabGroups.onDidChangeTabs(({ closed }) => {
    for (const { input } of closed) {
      if (
        input instanceof TabInputText &&
        input.uri.scheme === "spook" &&
        !open(input.uri)
      )
        lookup(input.uri)?.forgetSuccessfulRevision();
    }
  });
  return {
    keepPrevious(doc: TextDocument) {
      return !doc.isClosed && enabled() && open(doc.uri);
    },
    clear,
    dispose() {
      settings.dispose();
      tabs.dispose();
      clear();
    },
  };
}
