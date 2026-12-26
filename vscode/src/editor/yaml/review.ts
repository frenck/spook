import {
  type ExtensionContext,
  TabInputTextDiff,
  type TextEditor,
  type Uri,
  ViewColumn,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import { fromTheTop } from "../summary/top.ts";
import { registerPreviews } from "./diff-preview.ts";

function reviewTabs([before, after]: Uri[]) {
  return window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      ({ input }) =>
        input instanceof TabInputTextDiff &&
        input.original.toString() === before.toString() &&
        input.modified.toString() === after.toString(),
    );
}

// A review that stays open while another tab is in front, or while the home is
// away. Only closing its own tab, or signing out, ends it.
export type Staying = {
  over: () => boolean;
  opened: (original: Uri, modified: Uri) => void;
};

export function registerYamlReview(
  context: ExtensionContext,
  scheme: string,
  failure: string,
) {
  const previews = registerPreviews(context, scheme);
  let disposed = false;
  let running: { end: () => void; ended: Promise<void> } | undefined;
  context.subscriptions.push({
    dispose() {
      disposed = true;
    },
  });

  // Whether the change was approved. A review that stays open can outlive the
  // YAML it is about, so that is for the caller to check.
  return async function review(
    editor: TextEditor,
    title: string,
    next: string,
    current: () => boolean,
    question: string,
    canApply = true,
    staying?: Staying,
  ): Promise<boolean> {
    const { document, viewColumn } = editor;
    const version = document.version;
    const valid = () =>
      !disposed &&
      !document.isClosed &&
      version === document.version &&
      current();
    // A new review takes the place of the one that stayed open.
    while (staying && running) {
      running.end();
      await running.ended;
    }
    if (running || !valid() || window.activeTextEditor !== editor) return false;
    const before = document.getText();
    if (before === next) return false;

    let end = () => {};
    const replaced = new Promise<undefined>((resolve) => {
      end = () => resolve(undefined);
    });
    let ended = () => {};
    running = { end, ended: new Promise((resolve) => (ended = resolve)) };
    try {
      // A separate group keeps the original editor alive for the caller's edit.
      const pair = await previews.open(title, before, next, {
        viewColumn: ViewColumn.Beside,
        // VS Code puts the next file that opens in the place of a preview.
        preview: !staying,
        // One that stays has a summary above it.
        ...(staying && fromTheTop()),
      });
      const inFront = () => {
        const active = window.tabGroups.activeTabGroup.activeTab;
        return !!active && reviewTabs(pair).includes(active);
      };
      const visible = () => {
        if (!reviewTabs(pair).length) return false;
        if (staying) return !disposed && !staying.over();
        return (
          valid() &&
          (window.activeTextEditor?.document === document || inFront())
        );
      };
      let approved = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        if (visible()) {
          staying?.opened(pair[0], pair[1]);
          // A non-modal prompt leaves the diff scrollable. A home can disconnect
          // or the tab can close without the notification ever being dismissed.
          const stale = new Promise<undefined>((resolve) => {
            timer = setInterval(() => {
              if (!visible()) resolve(undefined);
            }, 500);
          });
          const apply = { title: t("Apply") };
          const answer = await Promise.race([
            stale,
            replaced,
            window.showInformationMessage(
              question,
              ...(canApply ? [apply] : []),
              { title: canApply ? t("Cancel") : t("Close") },
            ),
          ]);
          if (!visible()) return false;
          approved = canApply && answer === apply;
          // Restore focus only from this review, never from an unrelated tab.
          // Applying is about this document, whatever tab is in front by now.
          const back = !staying || (approved && valid()) || inFront();
          if (back && window.activeTextEditor?.document !== document)
            await window.showTextDocument(document, {
              viewColumn,
              preview: false,
            });
        }
      } finally {
        clearInterval(timer);
        previews.clear();
        const tabs = reviewTabs(pair);
        if (tabs.length) await window.tabGroups.close(tabs, true);
      }
      if (staying) return approved;
      return (
        approved && valid() && window.activeTextEditor?.document === document
      );
    } catch {
      void window.showWarningMessage(failure);
      return false;
    } finally {
      running = undefined;
      ended();
    }
  };
}
