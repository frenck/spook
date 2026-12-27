import { type TextDocument, type Uri, workspace } from "vscode";

import type { Draft } from "../drafts/draft.ts";
import type { SearchFile } from "../search/home-search.ts";

// What is on the screen of the home now, which counts instead of what is saved.
export function openDrafts(
  lookup: (uri: Uri) => Draft | undefined,
  home: () => string | undefined,
) {
  // An unchanged text gives the same object, so it is only read once.
  const drafts = new WeakMap<
    TextDocument,
    { version: number; file: SearchFile & { unsaved: boolean } }
  >();
  return () =>
    workspace.textDocuments.flatMap((doc) => {
      const draft = lookup(doc.uri);
      if (
        !draft ||
        doc.isClosed ||
        draft.isNew ||
        draft.accessIssue ||
        draft.home !== home()
      )
        return [];
      const text = doc.getText();
      const unsaved = draft.original !== text;
      const known = drafts.get(doc);
      if (known?.version === doc.version && known.file.unsaved === unsaved)
        return [known.file];
      const file = { ref: draft.ref, key: draft.key, text, unsaved };
      drafts.set(doc, { version: doc.version, file });
      return [file];
    });
}
