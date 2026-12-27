import { window, workspace } from "vscode";

import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { countText, t } from "../../../i18n.ts";
import type { Proposal } from "./changes.ts";

// What to say about the files a replacement is in: drafts of the home, or
// files of a linked folder.
export function scopeTexts(managed: boolean) {
  return managed
    ? {
        title: t("Managed drafts"),
        inSentence: t("managed drafts"),
        before: t(
          "Review and save each changed draft to publish it to Home Assistant.",
        ),
        after: t("Save each draft to publish."),
      }
    : {
        title: t("Linked files"),
        inSentence: t("linked files"),
        before: t(
          "VS Code Auto Save may write linked files immediately. Home Assistant will not be reloaded.",
        ),
        after: t("Home Assistant was not reloaded."),
      };
}
type ScopeTexts = ReturnType<typeof scopeTexts>;

const countChanges = (files: Proposal[]) =>
  files.reduce((sum, file) => sum + file.changes.length, 0);

export function confirmReplacement(
  files: Proposal[],
  { from, to }: { from: string; to: string },
  remote: Remote,
  scope: ScopeTexts,
) {
  return window.showWarningMessage(
    countText(
      files.length,
      "Replace {1} with {2} in {0} file?",
      "Replace {1} with {2} in {0} files?",
      from,
      to,
    ),
    {
      modal: true,
      detail: [
        homeName(remote) + " · " + scope.title,
        scope.before,
        t("This leaves the Home Assistant registry unchanged."),
      ].join("\n"),
    },
    countText(countChanges(files), "Apply {0} Change", "Apply {0} Changes"),
  );
}

// Says what was changed, with a way to look at each of the files.
export async function reviewApplied(
  files: Proposal[],
  remote: Remote,
  scope: ScopeTexts,
  current: () => Remote | undefined,
) {
  const review = await window.showInformationMessage(
    countText(
      countChanges(files),
      "Applied {0} change in {1}.",
      "Applied {0} changes in {1}.",
      scope.inSentence,
    ) +
      " " +
      scope.after,
    t("Review Files…"),
  );
  if (!review || current() !== remote) return;
  const file = await window.showQuickPick(
    files.map(({ uri, label, description }) => ({ uri, label, description })),
    {
      title: t("Changed files") + " · " + homeName(remote),
      matchOnDescription: true,
    },
  );
  if (!file || current() !== remote) return;
  const changed = workspace.textDocuments.find(
    (open) => open.uri.toString() === file.uri.toString(),
  );
  if (changed && !changed.isClosed)
    await window.showTextDocument(changed, { preview: false });
}
