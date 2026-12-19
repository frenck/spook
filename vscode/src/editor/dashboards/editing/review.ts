import {
  TabInputTextDiff,
  ViewColumn,
  window,
  type ExtensionContext,
  type TextEditor,
  type Uri,
} from "vscode";
import { registerPreviews } from "../../yaml/diff-preview.ts";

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

export function registerDashboardReview(context: ExtensionContext) {
  const previews = registerPreviews(context, "spook-dashboard-review");
  let disposed = false;
  let running = false;
  context.subscriptions.push({
    dispose() {
      disposed = true;
    },
  });

  return async function review(
    editor: TextEditor,
    title: string,
    next: string,
    current: () => boolean,
  ): Promise<boolean> {
    const { document, viewColumn } = editor;
    const version = document.version;
    const valid = () =>
      !disposed &&
      !document.isClosed &&
      version === document.version &&
      current();
    if (running || !valid() || window.activeTextEditor !== editor) return false;
    const before = document.getText();
    if (before === next) return false;

    running = true;
    try {
      // A separate group keeps the original editor alive for the caller's edit.
      const pair = await previews.open(title, before, next, {
        viewColumn: ViewColumn.Beside,
        preview: true,
      });
      const visible = () => {
        if (!valid()) return false;
        const tabs = reviewTabs(pair);
        const active = window.tabGroups.activeTabGroup.activeTab;
        return (
          tabs.length > 0 &&
          (window.activeTextEditor?.document === document ||
            (active && tabs.includes(active)))
        );
      };
      let approved = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        if (visible()) {
          // A non-modal prompt leaves the diff scrollable. A home can disconnect
          // or the tab can close without the notification ever being dismissed.
          const stale = new Promise<undefined>((resolve) => {
            timer = setInterval(() => {
              if (!visible()) resolve(undefined);
            }, 500);
          });
          const answer = await Promise.race([
            stale,
            window.showInformationMessage(
              "Apply the reviewed changes to the dashboard draft?",
              "Apply",
              "Cancel",
            ),
          ]);
          if (!visible()) return false;
          // Restore focus only from this review, never from an unrelated tab.
          if (window.activeTextEditor?.document !== document)
            await window.showTextDocument(document, {
              viewColumn,
              preview: false,
            });
          approved = answer === "Apply";
        }
      } finally {
        clearInterval(timer);
        previews.clear();
        const tabs = reviewTabs(pair);
        if (tabs.length) await window.tabGroups.close(tabs, true);
      }
      return (
        approved && valid() && window.activeTextEditor?.document === document
      );
    } catch {
      void window.showWarningMessage(
        "Could not review the dashboard changes. The draft was left unchanged.",
      );
      return false;
    } finally {
      running = false;
    }
  };
}
