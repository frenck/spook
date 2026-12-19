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
  actionDetails,
  actionGroups,
  type Action,
  type Domain,
  type Details,
} from "./action-model.ts";
import { actionSlot, actionSnippet } from "./action-insertion.ts";

type Node = Action | Domain;
type Choice = QuickPickItem & { command?: "insert" | "copy" | "docs" };

async function explain(details: Details) {
  const { id, card, fields } = details;
  const items: Choice[] = [
    { label: "$(add) Insert Action", command: "insert" },
    { label: "$(copy) Copy Action ID", command: "copy" },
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
) {
  const changes = new EventEmitter<void>();
  let generation = 0;
  let home: HomeData | undefined;
  let filter = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveIcon = documentIcons(undefined);
  let groups = new Set<Domain>();
  const leaves = new Map<string, Action>();

  function item(node: Node) {
    if ("domain" in node) {
      const row = new TreeItem(
        node.name,
        filter
          ? TreeItemCollapsibleState.Expanded
          : TreeItemCollapsibleState.Collapsed,
      );
      row.id = "domain:" + node.domain;
      row.tooltip = node.name + " (" + node.domain + ")";
      row.description = String(node.actions.length);
      row.iconPath = new ThemeIcon("extensions");
      return row;
    }
    if (leaves.get(node.id) !== node) return new TreeItem("Disconnected");
    const row = new TreeItem(
      node.name ? compact(node.name, 90) : readableKey(node.id.split(".")[1]),
    );
    row.contextValue = "spook.action";
    row.description = node.id;
    row.iconPath = new ThemeIcon("symbol-method");
    row.command = {
      command: "spook.explainAction",
      title: "Inspect Action",
      arguments: [generation, node.id],
    };
    if (home?.icons) {
      const icons = resolveIcon;
      return home
        .operationIcon("action", node.id)
        .then(async (icon) => {
          if (icon) row.iconPath = await icons(icon, "symbol-method");
          return leaves.get(node.id) === node
            ? row
            : new TreeItem("Disconnected");
        })
        .catch(() => row);
    }
    return row;
  }

  async function children(parent?: Node): Promise<Node[]> {
    if (!home) return [];
    if (parent)
      return "domain" in parent && groups.has(parent) ? parent.actions : [];
    const version = generation;
    const [catalog, titles] = await Promise.all([
      home.actions().catch(() => undefined),
      home.domainTitles(),
    ]);
    if (version !== generation) return [];
    if (!catalog) {
      view.message = "Could not load actions. Refresh to try again.";
      return [];
    }
    const domains = actionGroups(catalog.actions, filter, titles);
    groups = new Set(domains);
    leaves.clear();
    for (const { actions } of domains)
      for (const action of actions) leaves.set(action.id, action);
    view.message = domains.length
      ? undefined
      : filter
        ? "No matching actions. Try another name or integration."
        : "This home returned no actions.";
    return domains;
  }

  const view = window.createTreeView<Node>("spook.actions", {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getChildren: children,
      getTreeItem: item,
      async resolveTreeItem(row, node, token) {
        if (!home || !("id" in node) || leaves.get(node.id) !== node)
          return row;
        const data = home;
        const details = await actionDetails(data, node.id).catch(
          () => undefined,
        );
        if (
          !details ||
          token.isCancellationRequested ||
          leaves.get(node.id) !== node
        )
          return row;
        const image = await hoverImage(data, details.card, node.id).catch(
          () => undefined,
        );
        if (!token.isCancellationRequested && leaves.get(node.id) === node)
          row.tooltip = cardMarkdown(details.card, image);
        return row;
      },
    },
  });
  view.message = "Connect to Home Assistant to browse actions.";

  function redraw(query: string, delay = 0) {
    ++generation;
    clearTimeout(timer);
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

  async function insert(node: Action, details?: Details) {
    const editor = window.activeTextEditor;
    if (
      !home ||
      !editor ||
      editor.selections.length !== 1 ||
      !editor.selection.isEmpty
    ) {
      void window.showInformationMessage(
        "Place a single cursor on an empty action row.",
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
      leaves.get(node.id) === node;
    const offset = doc.offsetAt(selection.active);
    const source = await resolve(doc, offset);
    if (!current()) return;
    if (
      !source?.data ||
      source.data.actions !== data.actions ||
      !source.current()
    ) {
      void window.showInformationMessage(
        "Open an automation or script linked to this home.",
      );
      return;
    }
    const slot = actionSlot(source, offset);
    if (!slot) {
      void window.showInformationMessage(
        "Place the cursor on a blank action row or an empty list such as actions: [].",
      );
      return;
    }
    const action =
      details ?? (await actionDetails(data, node.id).catch(() => undefined));
    if (!current() || !source.current()) return;
    if (!action) {
      void window.showWarningMessage(
        "This action is unavailable. Refresh the action list.",
      );
      return;
    }
    const range = new Range(
      doc.positionAt(slot.start),
      doc.positionAt(slot.end),
    );
    const snippet = new SnippetString(actionSnippet(action, slot));
    if (
      !(await editor.insertSnippet(snippet, range, {
        undoStopBefore: true,
        undoStopAfter: true,
        keepWhitespace: true,
      }))
    )
      void window.showWarningMessage(
        "Could not insert the action. Check that the editor is writable.",
      );
  }

  async function copy(node: Action) {
    await env.clipboard.writeText(node.id);
    window.setStatusBarMessage("$(check) Copied " + node.id, 2500);
  }

  context.subscriptions.push(
    view,
    changes,
    commands.registerCommand("spook.filterActions", async () => {
      await commands.executeCommand("spook.actions.focus");
      if (!home) return;
      const version = generation;
      const query = await window.showInputBox({
        title: "Filter Home Assistant Actions",
        placeHolder: "Integration, action name or description",
        value: filter,
        validateInput: (text) =>
          text.length > 200 ? "Use a shorter filter." : undefined,
      });
      if (query !== undefined && generation === version) redraw(query.trim());
    }),
    commands.registerCommand("spook.clearActionFilter", () => redraw("")),
    commands.registerCommand("spook.refreshActions", () => {
      home?.invalidateActions();
      redraw(filter);
    }),
    commands.registerCommand("spook.copyActionId", (node?: Action) => {
      if (node && leaves.get(node.id) === node) return copy(node);
    }),
    commands.registerCommand("spook.insertAction", (node?: Action) => {
      if (node && leaves.get(node.id) === node) return insert(node);
    }),
    commands.registerCommand(
      "spook.explainAction",
      async (version: number, id: string) => {
        const node = leaves.get(id);
        if (!home || !node || version !== generation) return;
        const data = home;
        const details = await actionDetails(data, id).catch(() => undefined);
        if (leaves.get(id) !== node) return;
        if (!details) {
          void window.showWarningMessage(
            "This action is unavailable. Refresh the action list.",
          );
          return;
        }
        const choice = await explain(details);
        if (leaves.get(id) !== node) return;
        if (choice === "copy") return copy(node);
        if (choice === "insert") return insert(node, details);
        if (choice === "docs") {
          const docs = await data.actionDocs(id).catch(() => undefined);
          if (leaves.get(id) === node)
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
        leaves.clear();
        groups.clear();
        home = undefined;
      },
    },
  );
  return {
    connect(remote?: Remote, data?: HomeData) {
      home = remote && data;
      resolveIcon = documentIcons(home?.icons);
      view.message = home
        ? undefined
        : "Connect to Home Assistant to browse actions.";
      redraw("");
    },
    refresh: () => redraw(filter, 250),
  };
}
