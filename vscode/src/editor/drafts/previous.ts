import {
  TabInputText,
  window,
  workspace,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "./draft.ts";
import type { Saved, VersionKeeper } from "./history/keeper.ts";
import type { HistoryItem } from "./history/versions.ts";
import type { Removal } from "./manage-editor.ts";

export function historyItem({ home, ref, key }: Draft): HistoryItem {
  return { home, ref: { ...ref }, key };
}

// VS Code can cache a document after closing its last editor. Only retain a
// successful save's predecessor while the draft itself has an open tab. After
// that, only a history on disk still has it.
export function previousRevisions(
  lookup: (uri: Uri) => Draft | undefined,
  changed: () => void,
  keeper: VersionKeeper,
) {
  // By tab, for versions that go together with it.
  const kept = new Map<string, HistoryItem>();

  function open(uri: Uri) {
    return window.tabGroups.all.some((group) =>
      group.tabs.some(
        ({ input }) =>
          input instanceof TabInputText &&
          input.uri.toString() === uri.toString(),
      ),
    );
  }

  function keepPrevious(doc: TextDocument) {
    return !doc.isClosed && keeper.enabled() && open(doc.uri);
  }

  function clear() {
    for (const { uri } of workspace.textDocuments)
      if (uri.scheme === "spook") lookup(uri)?.forgetSuccessfulRevision();
  }

  function closed(uri: Uri) {
    lookup(uri)?.forgetSuccessfulRevision();
    const item = kept.get(uri.toString());
    kept.delete(uri.toString());
    if (item && !keeper.lasting) void keeper.drop(item);
  }

  // Whether versions of this tab can be kept, now or for as long as it is open.
  function keeps(uri: Uri, item: HistoryItem) {
    if (keeper.lasting) return true;
    if (!open(uri)) return false;
    kept.set(uri.toString(), item);
    return true;
  }

  const settings = workspace.onDidChangeConfiguration((event) => {
    if (
      event.affectsConfiguration("spook.drafts.undoSave") &&
      !keeper.enabled()
    ) {
      clear();
      changed();
    }
  });
  const tabs = window.tabGroups.onDidChangeTabs((event) => {
    for (const { input } of event.closed) {
      if (
        input instanceof TabInputText &&
        input.uri.scheme === "spook" &&
        !open(input.uri)
      )
        closed(input.uri);
    }
  });

  return {
    keepPrevious,

    // Called after every save. It starts by itself, so nobody waits for it.
    saved({ uri }: TextDocument, item: HistoryItem, save: Saved) {
      if (keeps(uri, item)) void keeper.saved(item, save);
    },

    deleted({ doc, draft, text, name }: Removal) {
      const item = historyItem(draft);
      if (keeps(doc.uri, item))
        void keeper.deleted(item, { text, name, revision: draft.revision });
    },

    // A tab that was closed and opened again can still undo its last save.
    async recall(doc: TextDocument | undefined) {
      const draft = doc && lookup(doc.uri);
      if (!draft || draft.isNew || draft.hasPrevious || !keepPrevious(doc))
        return;

      const { revision } = draft;
      const previous = await keeper.previous(historyItem(draft), revision);
      if (!previous || lookup(doc.uri) !== draft || !keepPrevious(doc)) return;
      if (draft.recallPrevious(previous, revision)) changed();
    },

    // This window let go of a home, so what it showed of it goes.
    clear(home?: string) {
      clear();
      keeper.leave(home);
    },
    dispose() {
      settings.dispose();
      tabs.dispose();
      clear();
    },
  };
}
