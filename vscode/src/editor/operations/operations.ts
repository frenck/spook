import {
  commands,
  type ExtensionContext,
  ProgressLocation,
  type QuickPickItem,
  QuickPickItemKind,
  type TextDocument,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { ConfigurationSource } from "../configuration/workspace.ts";
import { createOperations, type Interaction, realClock } from "./flow.ts";
import type { Notice } from "./messages.ts";
import { reloadDomains } from "./reload-context.ts";
import { groupReloads, type ReloadTarget } from "./reloads.ts";
import { type HomeFiles, savedReload } from "./saved-reload.ts";

type ReloadItem = QuickPickItem & {
  target?: ReloadTarget;
  current?: () => boolean;
};
type LinkedSource = (
  document: TextDocument,
) => Promise<ConfigurationSource | undefined>;

async function suggestion(source?: LinkedSource) {
  const editor = window.activeTextEditor;
  if (!editor || !source) return;
  const doc = editor.document;
  const offset = doc.offsetAt(editor.selection.active);
  const linked = await source(doc);
  if (!linked?.current()) return;
  const domains = await reloadDomains(
    linked.data,
    linked.path,
    offset,
    doc.getText(),
  );
  const current = () =>
    linked.current() &&
    window.activeTextEditor === editor &&
    doc.offsetAt(editor.selection.active) === offset;
  if (domains.length && current()) return { domains, current };
}

// One section per group, in the order of the catalog. Broad reloads sit in
// their own section so they are never mistaken for a single reload.
function reloadItems(
  targets: ReloadTarget[],
  context: Awaited<ReturnType<typeof suggestion>>,
) {
  const items: ReloadItem[] = [];

  for (const { label, targets: members, suggested } of groupReloads(
    targets,
    context?.domains ?? [],
  )) {
    items.push({ label: t(label), kind: QuickPickItemKind.Separator });
    for (const target of members)
      items.push({
        label: target.label,
        description: `${target.domain}.${target.service}`,
        detail: target.scope,
        target,
        current: suggested ? context?.current : undefined,
      });
  }

  return items;
}

function notify({ level, message }: Notice) {
  if (level === "error") void window.showErrorMessage(message);
  else if (level === "warning") void window.showWarningMessage(message);
  else void window.showInformationMessage(message);
}

const interaction: Omit<Interaction, "notify" | "pickReload"> = {
  unsavedEditors: () =>
    workspace.textDocuments.filter((document) => document.isDirty).length,

  async confirm({ message, detail, action }) {
    const answer = await window.showWarningMessage(
      message,
      { modal: true, detail },
      action,
    );
    return !!answer;
  },

  progress(title, task, { cancellable } = { cancellable: true }) {
    return Promise.resolve(
      window.withProgress(
        { location: ProgressLocation.Notification, title, cancellable },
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
  source?: LinkedSource,
  away?: () => Away | undefined,
  home: HomeFiles = { folder: () => undefined, project: async () => undefined },
) {
  const saved = savedReload(context, current, home, {
    reload: (services) => operations.reloadServices(services),
    choose: () => operations.reloadHome(),
    restart: () => operations.restartHome(),
  });
  const operations = createOperations(
    current,
    {
      ...interaction,
      reloading: saved.reloading,
      restarting: saved.restarting,
      async pickReload(remote, targets) {
        const context = await suggestion(source).catch(() => undefined);
        if (remote !== current()) return;
        const choice = await window.showQuickPick(
          reloadItems(targets, context),
          {
            title: t("Reload") + " · " + homeName(remote),
            placeHolder: t("Choose what to reload"),
            matchOnDescription: true,
            matchOnDetail: true,
          },
        );
        if (choice?.target)
          return { target: choice.target, current: choice.current };
      },

      async notify(notice, remote) {
        if (!remote || !showDiagnostics || current() !== remote)
          return notify(notice);
        const action = t("Show Repairs and Logs");
        const choice = await window.showErrorMessage(notice.message, action);
        if (!choice || current() !== remote) return;
        try {
          await showDiagnostics(remote);
        } catch {
          if (current() === remote)
            void window.showErrorMessage(t("Could not open Repairs and Logs."));
        }
      },
    },
    realClock,
    away,
  );

  context.subscriptions.push(
    commands.registerCommand(
      "spook.checkServerConfig",
      operations.checkServerConfig,
    ),
    commands.registerCommand("spook.reloadHome", operations.reloadHome),
    commands.registerCommand("spook.restartHome", operations.restartHome),
  );
  return saved;
}
