import * as vscode from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { readAutomations } from "../automations/written-automations.ts";
import { flowContext } from "../configuration/package-scope.ts";
import { isPrivateFile } from "../configuration/private-file.ts";
import type { ConfigurationSource } from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import { followAutomation, sameMoment } from "./follow.ts";
import {
  maxScenarioSeconds,
  rowScenario,
  type ScenarioEvent,
  type ScenarioModel,
} from "./model.ts";
import { simulationPage, simulationView } from "./page.ts";

type Editor = {
  current(): Remote | undefined;
  lookup(uri: vscode.Uri): Draft | undefined;
  source(doc: vscode.TextDocument): Promise<ConfigurationSource | undefined>;
};

export function registerAutomationSimulation(
  context: vscode.ExtensionContext,
  editor: Editor,
) {
  let panel: vscode.WebviewPanel | undefined;
  let panelHome: string | undefined;
  async function open() {
    const active = vscode.window.activeTextEditor;
    if (!active || !vscode.workspace.isTrusted) return;
    const { selection } = active;
    let doc = active.document;
    const { uri, version } = doc;
    if (doc.isClosed || !/\.ya?ml$/i.test(uri.path) || isPrivateFile(uri))
      return;
    const draft = editor.lookup(uri);
    const home = editor.current();
    const revision = draft?.revision;
    const source =
      uri.scheme === "spook" ? undefined : await editor.source(doc);
    if (!source && draft?.kind !== "automation") return;
    const current = () =>
      vscode.workspace.isTrusted &&
      !doc.isClosed &&
      doc.version === version &&
      home === editor.current() &&
      draft === editor.lookup(uri) &&
      revision === draft?.revision &&
      !draft?.accessIssue &&
      !draft?.busy &&
      (!source || source.current());
    if (
      !current() ||
      active !== vscode.window.activeTextEditor ||
      !selection.isEqual(active.selection)
    )
      return;
    const domain = source ? flowContext(source) : draft?.kind;
    const offset = doc.offsetAt(selection.active);
    const first = readAutomations(doc, domain)?.find(
      ({ start, end }) => offset >= start && offset <= end,
    );
    const opened = first && rowScenario(first.row);
    if (opened?.status !== "ok") {
      void vscode.window.showInformationMessage(
        t(
          "Choose an automation with one enabled trigger, a static duration and explicit actions.",
        ),
      );
      return;
    }

    panel?.dispose();
    const view = vscode.window.createWebviewPanel(
      "spook.automationSimulation",
      t("Automation simulation"),
      vscode.ViewColumn.Beside,
      { enableScripts: true, localResourceRoots: [] },
    );
    panel = view;
    panelHome =
      draft?.home ??
      (uri.scheme === "spook-config" ? editor.current()?.home : undefined);
    const automation = followAutomation(first!, !source);
    let model: ScenarioModel = opened;
    let note = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The text changed since it was read.
    let behind = false;
    // Keep the moment as it was chosen, with the automation it was chosen in.
    // Half a number typed in a delay then moves nothing for good.
    let choice: { event: ScenarioEvent; at?: number; model: ScenarioModel } = {
      event: "restart",
      model,
    };

    function show() {
      const { event, at } = choice;
      const moment =
        at === undefined
          ? undefined
          : sameMoment(choice.model, model, event === "retrigger", at);
      void view.webview.postMessage({
        ...simulationView(model, event, moment),
        asked: at,
        note,
      });
    }

    function follow() {
      clearTimeout(timer);
      behind = false;
      const rows = readAutomations(doc, domain);
      const row = rows && automation.find(rows);
      const next = row && rowScenario(row);
      if (next?.status === "ok") {
        model = next;
        note = "";
      } else if (!rows)
        note = t(
          "The YAML cannot be read right now. This is the last version that worked.",
        );
      else if (!row)
        note = t(
          "This automation is no longer in the text. This is the last version that worked.",
        );
      else
        note = t(
          "This automation cannot be simulated the way it is now. This is the last version that worked.",
        );
      show();
    }

    // Behind another tab nobody sees it. It catches up when it is back.
    function followSoon() {
      behind = true;
      clearTimeout(timer);
      if (view.visible) timer = setTimeout(follow, 250);
    }

    const sameFile = (other: vscode.TextDocument) =>
      other.uri.toString() === uri.toString();
    const subscriptions: vscode.Disposable[] = [
      vscode.workspace.onDidChangeTextDocument((change) => {
        if (!sameFile(change.document) || !change.contentChanges.length) return;
        automation.moved(change.contentChanges);
        followSoon();
      }),
      // Changing the language of a file closes and opens it as well.
      vscode.workspace.onDidOpenTextDocument((reopened) => {
        if (!sameFile(reopened)) return;
        doc = reopened;
        followSoon();
      }),
      vscode.workspace.onDidCloseTextDocument((closed) => {
        if (!sameFile(closed)) return;
        clearTimeout(timer);
        behind = false;
        note = t("The file is closed. This is the last version that worked.");
        show();
      }),
      view.webview.onDidReceiveMessage((input: unknown) => {
        // A page that was hidden starts over, and says so.
        if (input === "ready") return behind ? follow() : show();
        if (!input || typeof input !== "object" || !("event" in input)) return;
        const { event } = input;
        if (event !== "restart" && event !== "reload" && event !== "retrigger")
          return;
        const at = "at" in input ? input.at : undefined;
        if (
          at !== undefined &&
          (typeof at !== "number" ||
            !Number.isFinite(at) ||
            at < 0 ||
            at > maxScenarioSeconds)
        )
          return;
        choice = { event, at, model };
        show();
      }),
    ];
    subscriptions.push(
      view.onDidChangeViewState(() => {
        if (!view.visible) clearTimeout(timer);
        else if (behind) follow();
      }),
    );
    view.onDidDispose(() => {
      if (panel === view) panel = undefined;
      clearTimeout(timer);
      subscriptions.splice(0).forEach((subscription) => subscription.dispose());
    });
    view.webview.html = simulationPage();
  }
  context.subscriptions.push(
    {
      dispose() {
        panel?.dispose();
      },
    },
    vscode.commands.registerCommand("spook.automationSimulation", open),
  );

  // Nothing of a home stays on screen after somebody signs out of it. The
  // simulation of a file on this computer holds nothing of a home.
  return function changeHome(home?: string) {
    if (panelHome && panelHome !== home) panel?.dispose();
  };
}
