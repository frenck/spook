import { type Range, type Uri, window, workspace } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { countText, t } from "../../i18n.ts";
import type { Draft } from "../drafts/draft.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { hitRows, matchRange } from "./hit-rows.ts";
import type { SearchFile, SearchResults } from "./home-search.ts";

// Lists what a search found, and opens what is chosen.
export function resultList(
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  referenceUri: DraftFiles["referenceUri"],
  files: DraftFiles,
) {
  // A typed query can be narrowed, a search for uses cannot. Again repeats the
  // search when part of the home gave no answer.
  async function show(
    remote: Remote,
    query: string,
    result: SearchResults,
    { again }: { again?: () => Promise<void> } = {},
  ) {
    if (current() !== remote) return;
    const { hits, truncated, limited } = result;
    const found = limited
      ? t("First {0}. There are more.", hits.length)
      : countText(hits.length, "{0} match", "{0} matches") +
        (truncated ? " · " + t("Partial results") : "");
    const retry = result.failed ? again : undefined;
    if (!hits.length) {
      if (retry) {
        const choice = await window.showWarningMessage(
          t("Spook could not read all saved YAML on {0}.", homeName(remote)),
          t("Try Again"),
        );
        if (choice && current() === remote) await retry();
        return;
      }
      void window.showInformationMessage(
        !truncated
          ? t("No matches in managed YAML on {0}.", homeName(remote))
          : t("Nothing found in what Spook could read."),
      );
      return;
    }
    const rows = hitRows(hits);
    if (retry)
      rows.unshift({
        label: "$(refresh) " + t("Try Again"),
        description: t(
          "Spook could not read all saved YAML on {0}.",
          homeName(remote),
        ),
        again: true,
      });
    const picked = await window.showQuickPick(rows, {
      title: [homeName(remote), query, found].join(" · "),
      placeHolder: t("Filter by line, item ID or dashboard path"),
      matchOnDescription: true,
    });
    if (!picked || current() !== remote) return;
    if (picked.again) return retry?.();
    if (!picked.hit) return;
    await reveal(remote, picked.hit.file, matchRange(picked.hit.match));
  }

  async function documentOf(remote: Remote, file: SearchFile) {
    if (file.local) return files.reopenLocal(file.local);

    const uri = await referenceUri(remote.home, file.ref, file.key);
    if (current() === remote) return workspace.openTextDocument(uri);
  }

  async function reveal(remote: Remote, file: SearchFile, selection: Range) {
    if (current() !== remote) return;
    const doc = await documentOf(remote, file);
    if (!doc) return;
    const draft = lookup(doc.uri);
    if (
      current() !== remote ||
      doc.isClosed ||
      draft?.key !== file.key ||
      draft.home !== remote.home ||
      draft.kind !== file.ref.kind
    )
      return;
    const unchanged = doc.getText() === file.text;
    await window.showTextDocument(doc, {
      preview: false,
      selection: unchanged ? selection : undefined,
    });
    if (!unchanged)
      void window.showInformationMessage(
        t(
          "This draft has changed. Run the check or search again to locate the match.",
        ),
      );
  }

  return { show, reveal };
}
