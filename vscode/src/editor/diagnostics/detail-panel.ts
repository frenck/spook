import { ViewColumn, type WebviewPanel, window, workspace } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { ghostFolder } from "../../pages/ghost.ts";
import { mapping } from "../../protocol/values.ts";
import { tellAway } from "../away-notice.ts";
import { chatEnabled } from "../copilot/chat.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import { helpFix } from "./chat.ts";
import { detailHtml } from "./detail.ts";
import type { DiagnosticLinks } from "./diagnostic-links.ts";
import { repairTargets } from "./diagnostics-model.ts";
import type { Node } from "./diagnostics-tree.ts";
import type { DiagnosticsView } from "./diagnostics-view.ts";
import { repairFlow, type RepairStep } from "./repair-flow.ts";

export type OpenDocument = (
  remote: Remote,
  ref: DocumentRef,
  current: () => boolean,
) => Promise<void>;

type Message = { version: unknown; action: unknown; values?: unknown };

function isMessage(value: unknown): value is Message {
  return mapping(value) && "version" in value && "action" in value;
}

// What only the home can do. The rest also works while it is away.
const needsHome = new Set<unknown>(["repair", "submit", "document", "home"]);

function tellGone() {
  void window.showInformationMessage(
    t(
      "This item is no longer in the list. Use Refresh Repairs and Logs to see what is current.",
    ),
  );
}

function welcome(leaf: Node) {
  return leaf.row?.type === "repair" && leaf.row.item.severity === "note";
}

// Grouped logs can reuse an ID for a different error on refresh.
function sameRow(a: Node, b: Node) {
  return JSON.stringify(a.row) === JSON.stringify(b.row);
}

function sameRepair(before: Node, now: Node) {
  if (before.row?.type !== "repair" || now.row?.type !== "repair") return false;

  const was = repairTargets.get(before.row.item);
  const is = repairTargets.get(now.row.item);
  return (
    !!was &&
    !!is &&
    was.domain === is.domain &&
    was.issueId === is.issueId &&
    before.row.item.created === now.row.item.created
  );
}

// The details of one repair or log entry, and the steps to fix it.
export function detailPanel(
  list: DiagnosticsView,
  links: DiagnosticLinks,
  openDocument: OpenDocument,
) {
  let panel: WebviewPanel | undefined;
  let selection: Node | undefined;
  // Each paint has its own number. A button of an older one does nothing.
  let sequence = 0;
  let flow: ReturnType<typeof repairFlow>;
  let step: RepairStep | undefined;

  function resetFlow() {
    flow?.cancel();
    flow = undefined;
    step = undefined;
  }

  function ready(leaf: Node) {
    return (
      leaf.row?.type === "repair" &&
      workspace.isTrusted &&
      !list.away &&
      list.remote?.repairRequest &&
      repairTargets.has(leaf.row.item)
    );
  }

  async function advance(leaf: Node, values?: unknown, answered = true) {
    const { remote } = list;
    if (!remote?.repairRequest || leaf.row?.type !== "repair" || !ready(leaf))
      return;

    const task = (flow ??= repairFlow(leaf.row.item, remote.repairRequest));
    if (!task) return;

    const result = await task.advance(values);
    if (
      !result ||
      task !== flow ||
      list.remote !== remote ||
      !workspace.isTrusted ||
      selection !== leaf
    )
      return;

    step = result;
    paint(leaf, answered);
    if (result.finished) void list.refresh();
  }

  function paint(leaf: Node, answered = false) {
    if (!panel || !leaf.row) return;

    selection = leaf;
    const { locations } = leaf;
    panel.webview.html = detailHtml({
      row: leaf.row,
      version: ++sequence,
      canOpenYaml: !!locations && workspace.isTrusted,
      canOpenDocument: workspace.isTrusted,
      canAskCopilot: chatEnabled() && !welcome(leaf),
      location:
        locations?.length === 1 && locations[0].line !== 1
          ? locations[0].path + " · " + t("Line {0}", locations[0].line)
          : undefined,
      step: step ?? (ready(leaf) ? {} : undefined),
      answered,
      webview: panel.webview,
    });
  }

  function repair(selected: Node, live: Node, message: Message) {
    if (
      selected.row?.type !== "repair" ||
      live.row?.type !== "repair" ||
      !ready(live)
    )
      return;

    if (!sameRepair(selected, live)) {
      resetFlow();
      paint(live, true);
      return;
    }

    if (message.action === "repair") {
      if (!flow) return advance(selected);
      return;
    }
    if (step?.fields && "values" in message)
      return advance(selected, message.values);
  }

  async function openSource(selected: Node, version: unknown) {
    const ref = selected.row?.type === "repair" && selected.row.item.document;
    const { remote } = list;
    if (!ref || !remote || !workspace.isTrusted) return;

    const matches = () => {
      const row = list.find(selected.generation, selected.id)?.row;
      return (
        workspace.isTrusted &&
        selection === selected &&
        sequence === version &&
        list.remote === remote &&
        row?.type === "repair" &&
        row.item.document?.kind === ref.kind &&
        row.item.document.id === ref.id
      );
    };
    if (!matches()) return;

    try {
      await openDocument(remote, ref, matches);
    } catch {
      if (matches())
        void window.showWarningMessage(
          t(
            "Could not open this repair’s source. Refresh Repairs and Logs and check that the item is still available.",
          ),
        );
    }
  }

  async function receive(message: unknown) {
    if (!selection?.row || !isMessage(message) || message.version !== sequence)
      return;

    // A repair that is done has left the list already.
    const selected = selection;
    const { action } = message;
    if (step?.finished && action === "home") return links.openInHome();

    const live = list.find(selected.generation, selected.id);
    if (!live) return tellGone();

    if (list.away && needsHome.has(action)) return tellAway(list.away);

    switch (action) {
      case "cancel":
        resetFlow();
        paint(live, true);
        return;
      case "submit":
      case "repair":
        return repair(selected, live, message);
      case "copilot":
        if (!selected.row || welcome(selected) || !chatEnabled()) return;
        if (!sameRow(live, selected)) return tellGone();
        return helpFix(selected.row);
      case "document":
        return openSource(selected, message.version);
      case "yaml":
        if (!workspace.isTrusted || !sameRow(live, selected)) return;
        return links.openYaml(live);
      case "home":
        return links.openInHome(live);
      case "learn":
        return links.openLink(live);
    }
  }

  function open(title: string) {
    if (panel) {
      panel.title = title;
      panel.reveal();
      return;
    }

    const view = window.createWebviewPanel(
      "spook.diagnostic",
      title,
      ViewColumn.Active,
      { enableScripts: true, localResourceRoots: ghostFolder() },
    );
    panel = view;
    view.onDidDispose(() => {
      if (panel !== view) return;

      resetFlow();
      panel = undefined;
      selection = undefined;
    });
    view.webview.onDidReceiveMessage(async (message: unknown) => {
      if (panel === view) await receive(message);
    });
  }

  return {
    show(generation: number, id: string) {
      const leaf = list.find(generation, id);
      if (!leaf?.row) return tellGone();

      resetFlow();
      selection = leaf;
      open(leaf.row.type === "repair" ? t("Repair") : t("Log entry"));
      paint(leaf);
      if (welcome(leaf)) void advance(leaf, undefined, false);
    },
    // Home Assistant forgets a repair that was halfway.
    homeLost() {
      if (!flow || step?.finished || !selection) return;

      resetFlow();
      paint(selection);
    },
    close() {
      panel?.dispose();
    },
  };
}
