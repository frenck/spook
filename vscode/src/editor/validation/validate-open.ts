import {
  commands,
  ProgressLocation,
  TabInputText,
  TabInputTextDiff,
  window,
  workspace,
  type CancellationToken,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";

// VS Code also keeps documents around for previews and reference searches.
// Only check tabs that the user actually has open.
function openDrafts(home: string, lookup: (uri: Uri) => Draft | undefined) {
  const tabs = new Set<string>();
  for (const group of window.tabGroups.all) {
    for (const { input } of group.tabs) {
      if (input instanceof TabInputText) tabs.add(input.uri.toString());
      if (input instanceof TabInputTextDiff)
        tabs.add(input.modified.toString());
    }
  }
  return workspace.textDocuments.flatMap((doc) => {
    if (!tabs.has(doc.uri.toString())) return [];
    const draft = lookup(doc.uri);
    return draft?.home === home ? [{ doc, draft, version: doc.version }] : [];
  });
}

export function registerValidateOpen(
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  check: (
    doc: TextDocument,
    draft: Draft,
    token: CancellationToken,
  ) => Promise<{ count: number; truncated: boolean } | undefined>,
) {
  return commands.registerCommand("spook.validateOpen", async () => {
    const remote = current();
    if (!remote) return;
    if (!remote.client.result.capabilities.includes("editor.validate")) {
      void window.showErrorMessage(
        "Update Spook in Home Assistant and reconnect to validate drafts.",
      );
      return;
    }
    const tabs = openDrafts(remote.home, lookup);
    if (!tabs.length) {
      window.setStatusBarMessage("No open drafts for " + remote.name, 3500);
      return;
    }
    await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: "Validating open drafts · " + remote.name,
        cancellable: true,
      },
      async (progress, token) => {
        let count = 0;
        let skipped = 0;
        let truncated = false;
        const stopped = () =>
          token.isCancellationRequested || current() !== remote;
        for (const { doc, draft, version } of tabs) {
          if (stopped()) return;
          progress.report({
            message: draft.ref.id,
            increment: 100 / tabs.length,
          });
          if (
            doc.isClosed ||
            doc.version !== version ||
            lookup(doc.uri) !== draft ||
            draft.busy
          ) {
            skipped++;
            continue;
          }
          const result = await check(doc, draft, token).catch(() => undefined);
          if (!result) {
            skipped++;
            continue;
          }
          count += result.count;
          truncated ||= result.truncated;
        }
        if (stopped()) return;
        const summary = [
          `${tabs.length - skipped} of ${tabs.length} drafts checked`,
          `${count}${truncated ? "+" : ""} validation ${count === 1 ? "finding" : "findings"}`,
          skipped ? "Some drafts changed or could not be checked" : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
        if (skipped) void window.showWarningMessage(summary);
        else window.setStatusBarMessage(summary, 6000);
        if (count)
          await commands.executeCommand("workbench.actions.view.problems");
      },
    );
  });
}
