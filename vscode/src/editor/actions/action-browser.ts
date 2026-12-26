import {
  commands,
  env,
  type ExtensionContext,
  type QuickPickItem,
  QuickPickItemKind,
  window,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { compact } from "../hover/hover-card.ts";
import {
  detailsFor,
  type Entry,
  type Kind,
  labels,
  unavailableEntry,
} from "./catalog.ts";
import type { Details } from "./catalog-insertion.ts";
import { CatalogTree } from "./catalog-tree.ts";
import { insertEntry } from "./insert-at-cursor.ts";

type Choice = QuickPickItem & { command?: "insert" | "copy" | "docs" };

async function explain(details: Details) {
  const { id, card, fields } = details;
  const label = t("scope" in details ? labels[details.scope] : labels.action);
  const items: Choice[] = [
    { label: "$(add) " + t("Insert {0}", label), command: "insert" },
    { label: "$(copy) " + t("Copy {0} ID", label), command: "copy" },
    { label: "$(book) " + t("Open Documentation"), command: "docs" },
  ];
  for (const required of [true, false]) {
    const inputs = fields.filter((field) => field.required === required);
    if (!inputs.length) continue;
    items.push({
      kind: QuickPickItemKind.Separator,
      label: required ? t("Required inputs") : t("Optional inputs"),
    });
    for (const field of inputs)
      items.push({
        label: field.id,
        description: field.detail && compact(field.detail, 90),
        detail: field.description && compact(field.description, 200),
      });
  }
  return (
    await window.showQuickPick(items, {
      title: id,
      placeHolder: card.description
        ? compact(card.description, 160)
        : card.title,
      matchOnDescription: true,
      matchOnDetail: true,
    })
  )?.command;
}

async function copy(node: Entry) {
  await env.clipboard.writeText(node.id);
  window.setStatusBarMessage("$(check) " + t("Copied {0}", node.id), 2500);
}

export function registerActionBrowser(
  context: ExtensionContext,
  resolve: ResolveSource,
  refreshDiagnostics?: () => void,
) {
  const tree = new CatalogTree(resolve);
  let away: Away | undefined;

  async function openDocumentation(
    data: HomeData,
    node: Entry,
    details: Details,
  ) {
    const docs = await (
      node.scope === "action"
        ? data.actionDocs(node.id)
        : data.platformDocs(node.scope, node.id)
    ).catch(() => undefined);
    if (tree.has(node))
      await commands.executeCommand(
        "spook.openDocumentation",
        docs ?? details.card.docs,
      );
  }

  context.subscriptions.push(
    tree,
    tree.registerDrop(),
    commands.registerCommand("spook.filterActions", async () => {
      await commands.executeCommand("spook.actions.focus");
      if (!tree.home) return;
      const { generation } = tree;
      const query = await window.showInputBox({
        title: t("Search the Catalog"),
        placeHolder: t(
          "Search triggers, conditions and actions by name, integration or description",
        ),
        value: tree.filter,
        validateInput: (text) =>
          text.length > 200 ? t("Use a shorter filter.") : undefined,
      });
      if (query !== undefined && tree.generation === generation)
        tree.redraw(query.trim());
    }),
    commands.registerCommand("spook.clearActionFilter", () => tree.redraw("")),
    commands.registerCommand("spook.refreshActions", () => {
      if (away) return commands.executeCommand("spook.tryAgain");
      tree.home?.invalidateActions();
      refreshDiagnostics?.();
      tree.redraw(tree.filter);
    }),
    commands.registerCommand("spook.copyActionId", (node?: Entry) => {
      if (node && tree.has(node)) return copy(node);
    }),
    commands.registerCommand("spook.insertAction", (node?: Entry) => {
      if (node && tree.has(node)) return insertEntry(tree, resolve, node);
    }),
    commands.registerCommand(
      "spook.explainAction",
      async (generation: number, id: string, scope: Kind) => {
        const data = tree.home;
        const node = tree.find(scope, id);
        if (!data || !node || generation !== tree.generation) return;
        const details = await detailsFor(data, node).catch(() => undefined);
        if (!tree.has(node)) return;
        if (!details) {
          void window.showWarningMessage(unavailableEntry(node.scope));
          return;
        }
        const choice = await explain(details);
        if (!tree.has(node)) return;
        if (choice === "copy") return copy(node);
        if (choice === "insert")
          return insertEntry(tree, resolve, node, details);
        if (choice === "docs") return openDocumentation(data, node, details);
      },
    ),
  );
  return {
    connect(remote?: Remote, data?: HomeData, lost?: Away) {
      away = lost;
      // The catalog stays as it was while the home is away.
      if (lost && tree.home) return;
      tree.connect(remote, data);
    },
    refresh: () => tree.redraw(tree.filter, 250),
  };
}
