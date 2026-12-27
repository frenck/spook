import {
  commands,
  ProgressLocation,
  TabInputText,
  TabInputTextDiff,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { pluralKey, t, withoutLinks } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import type { Draft } from "../drafts/draft.ts";
import { tellTooOld } from "../open-update.ts";
import { mayCheck } from "./needed.ts";
import type { NeededIntegration } from "./validation.ts";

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

type Tab = ReturnType<typeof openDrafts>[number];

export type Batch = {
  cancelled: () => boolean;
  // The integrations that Home Assistant got a yes for to set up for this
  // draft.
  approved?: string[];
};

export type CheckOutcome =
  { count: number; truncated: boolean } | { needed: NeededIntegration[] };

export function registerValidateOpen(
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  check: (
    doc: TextDocument,
    draft: Draft,
    batch: Batch,
  ) => Promise<CheckOutcome | undefined>,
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
    if (!can(remote, "editor.validate")) {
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
        let checked = 0;
        let skipped = 0;
        let truncated = false;
        const stopped = () =>
          token.isCancellationRequested || current() !== remote;

        async function checkOne(
          { doc, draft, version }: Tab,
          approved?: string[],
        ) {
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
            return;
          }
          const result = await check(doc, draft, { cancelled, approved }).catch(
            () => undefined,
          );
          // Asked once already. Its blueprint can need another one by now.
          if (!result || ("needed" in result && approved)) {
            skipped++;
            return;
          }
          if ("needed" in result) return result.needed;

          checked++;
          count += result.count;
          truncated ||= result.truncated;
        }

        const asking: {
          tab: Tab;
          name: string;
          needed: NeededIntegration[];
        }[] = [];
        for (const tab of tabs) {
          if (stopped()) return;
          const name = withoutLinks(tab.draft.ref.id);
          progress.report({ message: name, increment: 100 / tabs.length });
          const needed = await checkOne(tab);
          if (needed) asking.push({ tab, name, needed });
        }

        // One question for all of them, once the others are done.
        if (!stopped() && asking.length && (await mayCheck(asking)))
          for (const { tab, name, needed } of asking) {
            if (stopped()) return;
            progress.report({ message: name });
            await checkOne(
              tab,
              needed.map(({ domain }) => domain),
            );
          }
        if (stopped()) return;
        const summary = [
          t("{0} of {1} drafts checked", checked, tabs.length),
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
