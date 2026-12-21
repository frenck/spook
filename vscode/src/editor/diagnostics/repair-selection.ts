import type { Remote } from "../../connection/session.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import { documentCatalog } from "../workspace/document-picker.ts";

// A repair can outlive a rename or a change from UI-managed to file-backed.
// Resolve ownership again on click, never from a title or a webview payload.
export async function repairSelection(remote: Remote, ref: DocumentRef) {
  const { documents } = await documentCatalog(remote, ref.kind);
  const matches = documents.filter(
    (doc) => doc.kind === ref.kind && doc.id === ref.id,
  );
  if (matches.length !== 1) return;
  const { ownership, traceKey } = matches[0];
  if (!ownership) return;
  return {
    home: remote.home,
    ref,
    file:
      ownership.source === "file"
        ? { key: ref.kind === "script" ? ownership.scriptKey : traceKey }
        : undefined,
  };
}
