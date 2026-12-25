import { compareText, t } from "../../../i18n.ts";
import type { Remote } from "../../../connection/session.ts";
import type { DocumentRef } from "../../drafts/draft.ts";
import { savedUses, searchFiles } from "../../search/home-search.ts";
import { validTargetId } from "../../targets/target-references.ts";
import { evidenceRanges } from "../xray/evidence.ts";
import { display } from "./attributes.ts";

export type Usage = {
  ref: DocumentRef;
  kind: DocumentRef["kind"];
  label: string;
};

// Search only returns candidates. Require a reference the editor can actually
// reveal, and keep YAML and line previews out of the webview.
export async function usedIn(
  remote: Remote,
  id: string,
  device: boolean,
  scriptAction?: string | null,
) {
  const kind = device ? "device" : "entity";
  if (!validTargetId(kind, id)) throw new Error(t("Invalid target."));
  const saved = await savedUses(remote, id, scriptAction, !device);
  // Who calls a script stays unknown as long as its key is.
  const truncated = saved.truncated || scriptAction === null;
  const items: Usage[] = [];
  let mentions = 0;
  for (const file of saved.files) {
    const { ref, text, label } = file;
    if (!evidenceRanges(ref.kind, text, { kind, id }, scriptAction).length) {
      // The ID is there, in a template or a card nobody here can read. That
      // is not the same as an item without it.
      const mentioned = device
        ? text.includes(id)
        : searchFiles(
            { files: [file], truncated: false },
            [],
            id,
            "reference",
            1,
            scriptAction,
          ).hits.length;
      if (mentioned) mentions++;
      continue;
    }
    items.push({
      ref,
      kind: ref.kind,
      label: (label && display(label)) || ref.id,
    });
  }
  items.sort(
    (a, b) => compareText(a.kind, b.kind) || compareText(a.label, b.label),
  );
  return { items, mentions, truncated };
}
