import { accessible } from "../accessibility.ts";
import {
  commands,
  env,
  EventEmitter,
  QuickPickItemKind,
  Range,
  SnippetString,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
  type ExtensionContext,
  type QuickPickItem,
} from "vscode";
import { readableKey } from "../home/domain-names.ts";
import { documentIcons } from "../workspace/icons/document-icons.ts";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { compact } from "../hover/hover-card.ts";
import { cardMarkdown, hoverImage } from "../hover/hover-markdown.ts";
import {
  catalog,
  detailsFor,
  key,
  labels,
  type Kind,
  type Entry,
  type Group,
  type Section,
} from "./catalog.ts";
import { catalogDragAndDrop } from "./catalog-drop.ts";
import { planInsertion, type Details } from "./catalog-insertion.ts";

type Node = Entry | Group | Section;
type Choice = QuickPickItem & { command?: "insert" | "copy" | "docs" };

async function explain(details: Details) {
  const { id, card, fields } = details;
  const label = "scope" in details ? labels[details.scope] : labels.action;
  const items: Choice[] = [
    { label: "$(add) Insert " + label, command: "insert" },
    { label: "$(copy) Copy " + label + " ID", command: "copy" },
    { label: "$(book) Open Documentation", command: "docs" },
  ];
  for (const required of [true, false]) {
    const inputs = fields.filter((field) => field.required === required);
    if (!inputs.length) continue;
    items.push({
      kind: QuickPickItemKind.Separator,
      label: required ? "Required inputs" : "Optional inputs",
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

export function registerActionBrowser(
  context: ExtensionContext,
  resolve: ResolveSource,
  refreshDiagnostics?: () => void,
) {
  const changes = new EventEmitter<void>();
  let generation = 0;
  let home: HomeData | undefined;
  let filter = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveIcon = documentIcons(undefined);
  let sections = new Set<Section>();
  let groups = new Set<Group>();
  const leaves = new Map<string, Entry>();

  function withIcon(row: TreeItem, node: Entry | Group, fallback: string) {
    row.iconPath = new ThemeIcon(fallback);
    if (!home?.icons) return row;
    const icons = resolveIcon;
    const icon =
      "domain" in node
        ? home.domainIcon(node.domain)
        : home.operationIcon(node.scope, node.id);
    return icon
      .then(async (name) => {
        if (name) row.iconPath = await icons(name, fallback);
      })
      .catch(() => undefined)
      .then(() => {
        const current =
          "domain" in node ? groups.has(node) : leaves.get(key(node)) === node;
        return current ? row : new TreeItem("Disconnected");
      });
  }

  function item(node: Node) {
    if ("domains" in node) {
      const row = new TreeItem(
        labels[node.scope] + "s",
        filter
          ? TreeItemCollapsibleState.Expanded
          : TreeItemCollapsibleState.Collapsed,
      );
      row.id = node.scope;
      row.description = String(node.count);
      row.accessibilityInformation = accessible(
        labels[node.scope] + "s",
        row.description,
      );
      row.iconPath = new ThemeIcon(
        { trigger: "zap", condition: "filter", action: "play" }[node.scope],
      );
      return row;
    }
    if ("domain" in node) {
      const row = new TreeItem(
        node.name,
        filter
          ? TreeItemCollapsibleState.Expanded
          : TreeItemCollapsibleState.Collapsed,
      );
      row.id = node.scope + ":domain:" + node.domain;
      row.tooltip = node.name + " (" + node.domain + ")";
      row.description = String(node.actions.length);
      row.accessibilityInformation = accessible(
        node.name,
        node.domain !== node.name && node.domain,
        node.actions.length +
          " " +
          node.scope +
          (node.actions.length === 1 ? "" : "s"),
      );
      if (node.domain === "built-in") {
        row.iconPath = new ThemeIcon("library");
        row.tooltip = "Built into Home Assistant";
        return row;
      }
      return withIcon(row, node, "extensions");
    }
    if (leaves.get(key(node)) !== node) return new TreeItem("Disconnected");
    const name = node.name
      ? compact(node.name, 90)
      : readableKey(node.id.split(".")[1] ?? node.id);
    const row = new TreeItem(name);
    row.accessibilityInformation = accessible(
      name,
      labels[node.scope],
      name !== node.id && node.id,
    );
    row.contextValue = "spook.action";
    row.description = node.id;
    row.command = {
      command: "spook.explainAction",
      title: "Inspect " + labels[node.scope],
      arguments: [generation, node.id, node.scope],
    };
    return withIcon(row, node, "symbol-method");
  }

  async function children(parent?: Node): Promise<Node[]> {
    if (!home) return [];
    if (parent) {
      if ("domains" in parent && sections.has(parent)) return parent.domains;
      return "domain" in parent && groups.has(parent) ? parent.actions : [];
    }
    const version = generation;
    const result = await catalog(home, filter);
    if (version !== generation) return [];
    sections = new Set(result.sections);
    groups = new Set(result.sections.flatMap((section) => section.domains));
    leaves.clear();
    for (const { actions } of groups)
      for (const entry of actions) leaves.set(key(entry), entry);
    view.message = result.unavailable.length
      ? "Could not load " +
        result.unavailable.join(", ") +
        ". Refresh to try again."
      : sections.size
        ? undefined
        : filter
          ? "No matches. Try another name or integration."
          : "This home returned an empty catalog.";
    return result.sections;
  }

  const drop = catalogDragAndDrop(
    (node) => (leaves.get(key(node)) === node ? home : undefined),
    resolve,
  );

  const view = window.createTreeView<Node>("spook.actions", {
    dragAndDropController: drop.controller,
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getChildren: children,
      getTreeItem: item,
      async resolveTreeItem(row, node, token) {
        if (!home || !("id" in node) || leaves.get(key(node)) !== node)
          return row;
        const data = home;
        const details = await detailsFor(data, node).catch(() => undefined);
        if (
          !details ||
          token.isCancellationRequested ||
          leaves.get(key(node)) !== node
        )
          return row;
        const image = await hoverImage(data, details.card, node.id).catch(
          () => undefined,
        );
        if (!token.isCancellationRequested && leaves.get(key(node)) === node)
          row.tooltip = cardMarkdown(details.card, image);
        return row;
      },
    },
  });
  view.message = "Connect to Home Assistant to browse the catalog.";

  function redraw(query: string, delay = 0) {
    ++generation;
    clearTimeout(timer);
    sections.clear();
    groups.clear();
    leaves.clear();
    filter = query;
    view.description = filter || undefined;
    void commands.executeCommand(
      "setContext",
      "spook.actionsFiltered",
      !!filter,
    );
    if (delay) timer = setTimeout(() => changes.fire(), delay);
    else changes.fire();
  }

  async function insert(node: Entry, details?: Details) {
    const editor = window.activeTextEditor;
    if (
      !home ||
      !editor ||
      editor.selections.length !== 1 ||
      !editor.selection.isEmpty
    ) {
      void window.showInformationMessage(
        `Place a single cursor on an empty ${node.scope} row.`,
      );
      return;
    }
    const { document: doc, selection } = editor;
    const data = home;
    const version = doc.version;
    const current = () =>
      home === data &&
      window.activeTextEditor === editor &&
      doc.version === version &&
      !doc.isClosed &&
      editor.selections.length === 1 &&
      editor.selection.isEqual(selection) &&
      leaves.get(key(node)) === node;
    const plan = await planInsertion(
      data,
      node,
      doc,
      doc.offsetAt(selection.active),
      resolve,
      current,
      details,
    );
    if (!plan) return;

    if (plan.problem === "unavailable") {
      void window.showWarningMessage(
        `This ${node.scope} is unavailable. Refresh the catalog.`,
      );
      return;
    }
    if (plan.problem) {
      void window.showInformationMessage(
        plan.problem === "home"
          ? "Open an automation or script linked to this home."
          : `Place the cursor on a blank ${node.scope} row or an empty list such as ${node.scope}s: [].`,
      );
      return;
    }

    const range = new Range(
      doc.positionAt(plan.start),
      doc.positionAt(plan.end),
    );
    const snippet = new SnippetString(plan.snippet);
    if (
      !(await editor.insertSnippet(snippet, range, {
        undoStopBefore: true,
        undoStopAfter: true,
        keepWhitespace: true,
      }))
    )
      void window.showWarningMessage(
        `Could not insert the ${node.scope}. Check that the editor is writable.`,
      );
  }

  async function copy(node: Entry) {
    await env.clipboard.writeText(node.id);
    window.setStatusBarMessage("$(check) Copied " + node.id, 2500);
  }

  context.subscriptions.push(
    view,
    changes,
    drop.register(),
    commands.registerCommand("spook.filterActions", async () => {
      await commands.executeCommand("spook.actions.focus");
      if (!home) return;
      const version = generation;
      const query = await window.showInputBox({
        title: "Search the Home Assistant Catalog",
        placeHolder:
          "Search triggers, conditions and actions by name, integration or description",
        value: filter,
        validateInput: (text) =>
          text.length > 200 ? "Use a shorter filter." : undefined,
      });
      if (query !== undefined && generation === version) redraw(query.trim());
    }),
    commands.registerCommand("spook.clearActionFilter", () => redraw("")),
    commands.registerCommand("spook.refreshActions", () => {
      home?.invalidateActions();
      refreshDiagnostics?.();
      redraw(filter);
    }),
    commands.registerCommand("spook.copyActionId", (node?: Entry) => {
      if (node && leaves.get(key(node)) === node) return copy(node);
    }),
    commands.registerCommand("spook.insertAction", (node?: Entry) => {
      if (node && leaves.get(key(node)) === node) return insert(node);
    }),
    commands.registerCommand(
      "spook.explainAction",
      async (version: number, id: string, scope: Kind) => {
        const node = leaves.get(scope + ":" + id);
        if (!home || !node || version !== generation) return;
        const data = home;
        const details = await detailsFor(data, node).catch(() => undefined);
        if (leaves.get(key(node)) !== node) return;
        if (!details) {
          void window.showWarningMessage(
            `This ${node.scope} is unavailable. Refresh the catalog.`,
          );
          return;
        }
        const choice = await explain(details);
        if (leaves.get(key(node)) !== node) return;
        if (choice === "copy") return copy(node);
        if (choice === "insert") return insert(node, details);
        if (choice === "docs") {
          const docs = await (
            node.scope === "action"
              ? data.actionDocs(id)
              : data.platformDocs(node.scope, id)
          ).catch(() => undefined);
          if (leaves.get(key(node)) === node)
            await commands.executeCommand(
              "spook.openDocumentation",
              docs ?? details.card.docs,
            );
        }
      },
    ),
    {
      dispose() {
        ++generation;
        clearTimeout(timer);
        drop.reset();
        leaves.clear();
        sections.clear();
        groups.clear();
        home = undefined;
      },
    },
  );
  return {
    connect(remote?: Remote, data?: HomeData) {
      home = remote && data;
      drop.reset();
      resolveIcon = documentIcons(home?.icons);
      view.message = home
        ? undefined
        : "Connect to Home Assistant to browse the catalog.";
      redraw("");
    },
    refresh: () => redraw(filter, 250),
  };
}
