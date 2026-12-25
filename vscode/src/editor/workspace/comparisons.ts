import { type Uri, workspace } from "vscode";

import { type ManagedDocument, render } from "../drafts/draft.ts";
import { quotesLike } from "../yaml/write.ts";

// The read-only side of a difference, for as long as somebody has it open.
export function savedTexts(draftText: (uri: Uri) => string | undefined) {
  const texts = new Map<string, string>();

  function originalComparison(uri: Uri, text: string) {
    const original = uri.with({
      scheme: "spook-saved",
      query: "original-" + crypto.randomUUID(),
    });
    texts.set(original.toString(), text);
    return original;
  }

  // Without another text to put it next to, it goes next to the draft.
  function comparison(uri: Uri, item: ManagedDocument, beside?: string) {
    const saved = uri.with({ scheme: "spook-saved", query: item.revision });
    const other = beside ?? draftText(uri) ?? "";
    texts.set(saved.toString(), quotesLike(render(item.config), other));
    return saved;
  }

  return {
    originalComparison,
    comparison,
    subscriptions: [
      workspace.registerTextDocumentContentProvider("spook-saved", {
        provideTextDocumentContent: (uri) => texts.get(uri.toString()),
      }),
      workspace.onDidCloseTextDocument((doc) => {
        // Changing language mode reopens the same, still-live document.
        if (doc.isClosed !== false && doc.uri.scheme === "spook-saved")
          texts.delete(doc.uri.toString());
      }),
    ],
  };
}
