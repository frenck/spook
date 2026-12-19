import {
  commands,
  ProgressLocation,
  QuickPickItemKind,
  window,
  workspace,
  type ExtensionContext,
  type QuickPickItem,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { createOperations, type Interaction } from "./flow.ts";
import { homeLabel, type Notice } from "./messages.ts";
import { reloadGroups, type ReloadTarget } from "./reloads.ts";

type ReloadItem = QuickPickItem & { target?: ReloadTarget };

// One section per group, in the order of the catalog. Broad reloads sit in
// their own section so they are never mistaken for a single reload.
function reloadItems(targets: ReloadTarget[]) {
  const items: ReloadItem[] = [];

  for (const group of reloadGroups) {
    const members = targets.filter((target) => target.group === group);
    if (!members.length) continue;

    items.push({ label: group, kind: QuickPickItemKind.Separator });
    for (const target of members)
      items.push({
        label: target.label,
        description: `${target.domain}.${target.service}`,
        detail: target.scope,
        target,
      });
  }

  return items;
}

function notify({ level, message }: Notice) {
  if (level === "error") void window.showErrorMessage(message);
  else if (level === "warning") void window.showWarningMessage(message);
  else void window.showInformationMessage(message);
}

const interaction: Omit<Interaction, "notify"> = {
  unsavedEditors: () =>
    workspace.textDocuments.filter((document) => document.isDirty).length,

  async pickReload(remote, targets) {
    const choice = await window.showQuickPick(reloadItems(targets), {
      title: `Reload · ${homeLabel(remote)}`,
      placeHolder: "Choose what to reload",
      matchOnDescription: true,
      matchOnDetail: true,
    });
    return choice?.target;
  },

  async confirm({ message, detail, action }) {
    const answer = await window.showWarningMessage(
      message,
      { modal: true, detail },
      action,
    );
    return answer === action;
  },

  progress(title, task) {
    return Promise.resolve(
      window.withProgress(
        { location: ProgressLocation.Notification, title, cancellable: true },
        (progress, token) => {
          const controller = new AbortController();
          token.onCancellationRequested(() => controller.abort());

          return task({
            signal: controller.signal,
            update: (message) => progress.report({ message }),
          });
        },
      ),
    );
  },
};

// Operations act on the home that is selected when the command runs, and
// again check it is still the selected one before anything changes.
export function registerOperations(
  context: ExtensionContext,
  current: () => Remote | undefined,
  showDiagnostics?: (remote: Remote) => Promise<void>,
) {
  const { checkServerConfig, reloadHome, restartHome } = createOperations(
    current,
    {
      ...interaction,
      async notify(notice, remote) {
        if (!remote || !showDiagnostics || current() !== remote)
          return notify(notice);
        const action = "Show Repairs and Logs";
        const choice = await window.showErrorMessage(notice.message, action);
        if (choice !== action || current() !== remote) return;
        try {
          await showDiagnostics(remote);
        } catch {
          if (current() === remote)
            void window.showErrorMessage("Could not open Repairs and Logs.");
        }
      },
    },
  );

  context.subscriptions.push(
    commands.registerCommand("spook.checkServerConfig", checkServerConfig),
    commands.registerCommand("spook.reloadHome", reloadHome),
    commands.registerCommand("spook.restartHome", restartHome),
  );
}
