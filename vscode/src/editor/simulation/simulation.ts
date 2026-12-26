import {
  commands,
  type ExtensionContext,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { readAutomations } from "../automations/written-automations.ts";
import { flowContext } from "../configuration/package-scope.ts";
import { isPrivateFile } from "../configuration/private-file.ts";
import type { ConfigurationSource } from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import { rowScenario } from "./model.ts";
import { SimulationPanel } from "./simulation-panel.ts";

type Editor = {
  current(): Remote | undefined;
  lookup(uri: Uri): Draft | undefined;
  source(doc: TextDocument): Promise<ConfigurationSource | undefined>;
};

export function registerAutomationSimulation(
  context: ExtensionContext,
  editor: Editor,
) {
  let panel: SimulationPanel | undefined;
  let panelHome: string | undefined;

  async function open() {
    const active = window.activeTextEditor;
    if (!active || !workspace.isTrusted) return;
    const { document: doc, selection } = active;
    const { uri, version } = doc;
    if (doc.isClosed || !/\.ya?ml$/i.test(uri.path) || isPrivateFile(uri))
      return;
    const draft = editor.lookup(uri);
    const home = editor.current();
    const revision = draft?.revision;
    const source =
      uri.scheme === "spook" ? undefined : await editor.source(doc);
    if (!source && draft?.kind !== "automation") return;
    if (
      !workspace.isTrusted ||
      doc.isClosed ||
      doc.version !== version ||
      home !== editor.current() ||
      draft !== editor.lookup(uri) ||
      revision !== draft?.revision ||
      draft?.accessIssue ||
      draft?.busy ||
      (source && !source.current()) ||
      active !== window.activeTextEditor ||
      !selection.isEqual(active.selection)
    )
      return;

    const domain = source ? flowContext(source) : draft?.kind;
    const offset = doc.offsetAt(selection.active);
    const row = readAutomations(doc, domain)?.find(
      ({ start, end }) => offset >= start && offset <= end,
    );
    const model = row && rowScenario(row.row);
    if (!row || model?.status !== "ok") {
      void window.showInformationMessage(
        t(
          "Choose an automation with one enabled trigger, a static duration and explicit actions.",
        ),
      );
      return;
    }

    panel?.dispose();
    const opened: SimulationPanel = new SimulationPanel(
      { doc, domain, row, only: !source, model },
      () => {
        if (panel === opened) panel = undefined;
      },
    );
    panel = opened;
    panelHome =
      draft?.home ??
      (uri.scheme === "spook-config" ? editor.current()?.home : undefined);
  }

  context.subscriptions.push(
    { dispose: () => panel?.dispose() },
    commands.registerCommand("spook.automationSimulation", open),
  );

  // Nothing of a home stays on screen after signing out of it. The simulation
  // of a file on this computer holds nothing of a home.
  return function changeHome(home?: string) {
    if (panelHome && panelHome !== home) panel?.dispose();
  };
}
