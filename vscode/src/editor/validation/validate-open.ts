import { pluralKey, t } from "../../i18n.ts";
import { tellTooOld } from "../open-update.ts";
import {
  commands,
  ProgressLocation,
  TabInputText,
  TabInputTextDiff,
  window,
  workspace,
  type TextDocument,
  type Uri,
} from "vscode";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";

// VS Code also keeps documents around for previews and reference searches.
// Only check tabs that the user actually has open.
function tabUris() {
  const tabs = new Set<string>();
  for (const group of window.tabGroups.all) {
    for (const { input } of group.tabs) {
      if (input instanceof TabInputText) tabs.add(input.uri.toString());
      if (input instanceof TabInputTextDiff)
        tabs.add(input.modified.toString());
    }
  }
  return tabs;
}

function openDrafts(home: string, lookup: (uri: Uri) => Draft | undefined) {
  const tabs = tabUris();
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
    cancelled: () => boolean,
  ) => Promise<{ count: number; truncated: boolean } | undefined>,
) {
  // A second batch would supersede the first batch's per-document checks.
  // A new connection can start immediately while the old one winds down.
  const running = new WeakSet<Remote>();
  return commands.registerCommand("spook.validateOpen", async () => {
    const remote = current();
    if (!remote || running.has(remote)) return;
    running.add(remote);
    try {
      await validate(remote);
    } finally {
      running.delete(remote);
    }
  });

  async function validate(remote: Remote) {
    if (!remote.client.result.capabilities.includes("editor.validate")) {
      void tellTooOld(remote, "validate");
      return;
    }
    const tabs = openDrafts(remote.home, lookup);
    if (!tabs.length) {
      window.setStatusBarMessage(
        t("No open drafts for {0}", homeName(remote)),
        3500,
      );
      return;
    }
    await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: t("Validating open drafts · {0}", homeName(remote)),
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
          // A closed tab may leave its document cached by VS Code.
          const cancelled = () =>
            stopped() || !tabUris().has(doc.uri.toString());
          if (
            cancelled() ||
            doc.isClosed ||
            doc.version !== version ||
            lookup(doc.uri) !== draft ||
            draft.busy
          ) {
            skipped++;
            continue;
          }
          const result = await check(doc, draft, cancelled).catch(
            () => undefined,
          );
          if (!result) {
            skipped++;
            continue;
          }
          count += result.count;
          truncated ||= result.truncated;
        }
        if (stopped()) return;
        const summary = [
          t("{0} of {1} drafts checked", tabs.length - skipped, tabs.length),
          t(
            pluralKey(
              count,
              "{0} validation finding",
              "{0} validation findings",
            ),
            String(count) + (truncated ? "+" : ""),
          ),
          skipped
            ? t("Some drafts closed, changed or could not be checked")
            : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
        if (skipped) void window.showWarningMessage(summary);
        else window.setStatusBarMessage(summary, 6000);
        if (count)
          await commands.executeCommand("workbench.actions.view.problems");
      },
    );
  }
}
