import {
  commands,
  env,
  type ExtensionContext,
  type Uri,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import { helpFix } from "../diagnostics/chat.ts";
import { loadLogs } from "../diagnostics/diagnostics-data.ts";
import type { DiagnosticsView } from "../diagnostics/diagnostics-view.ts";
import { LogReport } from "../diagnostics/log-report.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { errorAt, isSameError } from "./log-entry.ts";
import type { LogOrigin } from "./log-origin.ts";

// What to do with the error at the cursor in a log.
export function registerLogActions(
  context: ExtensionContext,
  view: DiagnosticsView,
  origin: (uri: Uri) => LogOrigin,
  showDetails: (generation: number, id: string) => void,
) {
  async function atCursor() {
    const editor = window.activeTextEditor;
    if (!editor || !workspace.isTrusted) return;

    const { document: doc, selection } = editor;
    const { remote, live } = origin(doc.uri);
    // Which integrations a home has says nothing about the log of another one.
    const home = live ? remote : undefined;
    const { generation } = view;
    const valid = () =>
      !doc.isClosed && (!home || view.generation === generation);

    // This takes the text right away. A log that gets lines after that does not
    // change what was selected.
    const entry = await errorAt(doc, selection.active.line, home);
    if (!valid()) return;
    if (entry) return { entry, home, valid };
    void window.showInformationMessage(
      t("There is no error or warning of Home Assistant here."),
    );
  }

  async function askCopilot() {
    const found = await atCursor();
    if (!found) return;
    const { entry, home } = found;
    const report = new LogReport(entry, home?.client.homeassistant);
    return helpFix({ type: "log", item: entry }, report);
  }

  // The entry of the list knows more: how often it happened, and where.
  async function report() {
    const found = await atCursor();
    if (!found) return;
    const { entry, home, valid } = found;
    if (!home)
      return void window.showInformationMessage(
        t("Connect to the home linked to this document."),
      );

    const listed = await takingItsTime(loadLogs(home.client));
    if (!valid()) return;

    const same =
      listed.status === "ready"
        ? listed.items.filter((item) => isSameError(item, entry))
        : [];
    // Of two that fit, nobody knows which one this is.
    const known = same.length === 1 ? same[0] : entry;
    showDetails(view.generation, view.hold(known).id);
  }

  async function copy() {
    const found = await atCursor();
    if (!found) return;
    await env.clipboard.writeText(new LogReport(found.entry, undefined).text);
    window.setStatusBarMessage("$(check) " + t("Copied to clipboard"), 2500);
  }

  context.subscriptions.push(
    commands.registerCommand("spook.fixLogEntry", askCopilot),
    commands.registerCommand("spook.reportLogEntry", report),
    commands.registerCommand("spook.copyLogEntry", copy),
  );
}
