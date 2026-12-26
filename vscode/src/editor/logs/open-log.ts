import {
  commands,
  type ExtensionContext,
  type QuickPickItem,
  QuickPickItemKind,
  type Uri,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import { tellAway } from "../away-notice.ts";
import type { Node } from "../diagnostics/diagnostics-tree.ts";
import type { DiagnosticsView } from "../diagnostics/diagnostics-view.ts";
import { showFailure } from "../open-update.ts";
import { takingItsTime } from "../taking-its-time.ts";
import {
  homeAssistantLog,
  type HomeLog,
  listLogs,
  type LogGroup,
} from "./home-logs.ts";
import { LogDocuments } from "./log-documents.ts";
import { lineOfError } from "./log-entry.ts";

type Choice = QuickPickItem & { log?: HomeLog };

const headings: Partial<Record<LogGroup, string>> = {
  apps: "Apps",
  system: "System",
  rare: "System",
};

function choicesOf(logs: HomeLog[]) {
  const choices: Choice[] = [];
  let heading: string | undefined;
  for (const log of logs) {
    const next = headings[log.group];
    if (next && next !== heading)
      choices.push({ label: t(next), kind: QuickPickItemKind.Separator });
    heading = next;
    choices.push({
      // VS Code makes an icon of this in a list, and an app can have any name.
      label: log.name.replaceAll("$(", "$ ("),
      description:
        log.missing ?? (log.failed ? t("Stopped with an error") : undefined),
      log,
    });
  }
  return choices;
}

async function chooseLog(view: DiagnosticsView) {
  const { remote, away, generation } = view;
  if (away) return void tellAway(away);
  if (!remote)
    return void window.showInformationMessage(
      t("Connect to Home Assistant to open its logs."),
    );

  const logs = await takingItsTime(listLogs(remote));
  if (generation !== view.generation) return;
  const picked = await window.showQuickPick(choicesOf(logs), {
    title: t("Open Log"),
    placeHolder: t("Which log do you want to read?"),
  });
  if (generation === view.generation) return picked?.log;
}

export function registerLogs(context: ExtensionContext, view: DiagnosticsView) {
  const documents = new LogDocuments(view);

  async function openLog(selected?: HomeLog, generation?: number) {
    // A row of another home does nothing.
    if (selected && generation !== view.generation) return;
    try {
      const log = selected ?? (await chooseLog(view));
      if (log?.missing) void window.showInformationMessage(log.missing);
      else if (log) await documents.show(log);
    } catch (error) {
      showFailure(error, t("Could not open this log."));
    }
  }

  // Goes to the line of an entry in Repairs and Logs.
  async function showInLog(selected?: Node) {
    const { remote, away, generation } = view;
    const row = view.latest(selected)?.row;
    if (away) return void tellAway(away);
    if (!remote || row?.type !== "log") return;
    try {
      const logs = await takingItsTime(listLogs(remote));
      if (generation !== view.generation) return;
      const log = logs.find(({ source }) => source === homeAssistantLog);
      if (!log || log.missing)
        return void window.showInformationMessage(
          log?.missing ?? t("Could not open this log."),
        );

      const found = await documents.show(log, (text) =>
        lineOfError(text, row.item),
      );
      if (found === false)
        void window.showInformationMessage(
          t("This entry is not in the last lines of the log anymore."),
        );
    } catch (error) {
      showFailure(error, t("Could not open this log."));
    }
  }

  // The button in a tab gives its address, the Command Palette does not.
  const addressOf = (uri?: Uri) => uri ?? window.activeTextEditor?.document.uri;

  context.subscriptions.push(
    documents,
    commands.registerCommand("spook.openLog", openLog),
    commands.registerCommand("spook.showInLog", showInLog),
    commands.registerCommand("spook.refreshLog", (given?: Uri) => {
      const uri = addressOf(given);
      // Another way to get back what a tab showed before a restart.
      if (!uri || !documents.refresh(uri)) return openLog();
    }),
    commands.registerCommand("spook.loadEarlierLines", (given?: Uri) => {
      const uri = addressOf(given);
      return uri && documents.loadEarlier(uri);
    }),
  );
  return documents;
}
