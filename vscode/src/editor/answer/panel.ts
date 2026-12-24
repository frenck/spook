import { ViewColumn, commands, window, type WebviewPanel } from "vscode";
import { t } from "../../i18n.ts";

// What somebody can go to in an answer. Every answer and every question starts
// a new one. What a page sends about an older version is about something that is
// no longer there.
export function answerTargets<Target>() {
  let version = 0;
  let targets: Target[] = [];
  return {
    get version() {
      return version;
    },
    renew() {
      version++;
      targets = [];
    },
    add(next: Target) {
      targets.push(next);
      return targets.length - 1;
    },
    picked(message: Record<string, unknown>) {
      if (typeof message.target !== "number" || message.version !== version)
        return;
      return targets[message.target];
    },
  };
}

// What opens goes next to the answer, never over it.
export async function besideAnswer(
  panel: WebviewPanel,
  valid: () => boolean,
  work: () => Promise<void>,
) {
  await commands.executeCommand(
    panel.viewColumn === ViewColumn.One
      ? "workbench.action.focusSecondEditorGroup"
      : "workbench.action.focusFirstEditorGroup",
  );
  if (!valid()) return;
  try {
    await work();
  } catch (error) {
    if (!valid()) return;
    panel.reveal();
    void window.showErrorMessage(
      error instanceof Error ? error.message : t("Could not open it."),
    );
  }
}
