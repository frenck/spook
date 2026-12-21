import * as vscode from "vscode";
import { t } from "../i18n.ts";
import { maxScenarioSeconds, scenarioModel } from "./copilot-behavior.ts";
import { flowContext } from "./configuration/package-scope.ts";
import type { ConfigurationSource } from "./configuration/workspace.ts";
import type { Draft } from "./drafts/draft.ts";
import { timelinePage, timelineView } from "./automation-timeline-page.ts";

type Editor = {
  current(): unknown;
  lookup(uri: vscode.Uri): Draft | undefined;
  source(doc: vscode.TextDocument): Promise<ConfigurationSource | undefined>;
};

export function registerAutomationTimeline(
  context: vscode.ExtensionContext,
  editor: Editor,
) {
  let panel: vscode.WebviewPanel | undefined;
  async function open() {
    const active = vscode.window.activeTextEditor;
    if (!active || !vscode.workspace.isTrusted) return;
    const { document: doc, selection } = active;
    const { uri, version } = doc;
    if (
      doc.isClosed ||
      !/\.ya?ml$/i.test(uri.path) ||
      /(?:^|\/)(?:secrets\.ya?ml$|\.storage\/)/i.test(uri.path)
    )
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
    const model = scenarioModel(
      doc.getText(),
      doc.offsetAt(selection.active),
      source ? flowContext(source) : draft?.kind,
    );
    if (model.status !== "ok") {
      void vscode.window.showInformationMessage(
        t(
          "Choose an automation with one enabled trigger, a static duration and explicit actions.",
        ),
      );
      return;
    }
    panel?.dispose();
    const view = vscode.window.createWebviewPanel(
      "spook.automationTimeline",
      t("Automation timeline"),
      vscode.ViewColumn.Beside,
      { enableScripts: true, localResourceRoots: [] },
    );
    panel = view;
    const subscriptions: vscode.Disposable[] = [];
    function verify() {
      if (view !== panel) return false;
      if (current()) return true;
      view.dispose();
      void vscode.window.showInformationMessage(
        t("The source changed. Open the timeline again."),
      );
      return false;
    }
    view.onDidDispose(() => {
      if (panel === view) panel = undefined;
      subscriptions.splice(0).forEach((subscription) => subscription.dispose());
    });
    subscriptions.push(
      vscode.workspace.onDidChangeTextDocument((change) => {
        if (change.document === doc) verify();
      }),
      vscode.workspace.onDidCloseTextDocument((closed) => {
        if (closed === doc) verify();
      }),
      view.onDidChangeViewState(verify),
      view.webview.onDidReceiveMessage((input: unknown) => {
        if (
          !verify() ||
          !input ||
          typeof input !== "object" ||
          !("event" in input)
        )
          return;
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
        void view.webview.postMessage(timelineView(model, event, at));
      }),
    );
    view.webview.html = timelinePage(model);
  }
  context.subscriptions.push(
    {
      dispose() {
        panel?.dispose();
      },
    },
    vscode.commands.registerCommand("spook.automationTimeline", open),
  );
}
