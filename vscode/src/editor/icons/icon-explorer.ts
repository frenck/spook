import {
  ColorThemeKind,
  commands,
  env,
  EventEmitter,
  Range,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  Uri,
  window,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { iconBrowser, iconPages, type IconGroup } from "./icon-browser.ts";
import type { IconChoice } from "./icon-catalog.ts";
import { iconImage } from "./icon-drawings.ts";
import { iconPosition } from "./icon-position.ts";
import { iconTooltip } from "./icon-preview.ts";

type Leaf = IconChoice & { drawing: unknown };
type Node = Leaf | IconGroup;

export function registerIconExplorer(
  context: ExtensionContext,
  resolve: ResolveSource,
) {
  const changes = new EventEmitter<void>();
  let generation = 0;
  let home: HomeData | undefined;
  let filter = "";
  let catalog: Promise<ReturnType<typeof iconBrowser>> | undefined;
  let force = false;
  let groups = new WeakSet<IconGroup>();
  const leaves = new Map<string, Leaf>();

  function item(node: Node) {
    if ("choices" in node) {
      if (!groups.has(node)) return new TreeItem("Disconnected");
      const row = new TreeItem(node.label, TreeItemCollapsibleState.Collapsed);
      row.description = String(node.choices.length);
      row.iconPath = new ThemeIcon("folder");
      return row;
    }
    if (leaves.get(node.id) !== node) return new TreeItem("Disconnected");
    const row = new TreeItem(node.id);
    row.contextValue = "spook.icon";
    const light = iconImage(node.drawing, false);
    const dark = iconImage(node.drawing, true);
    if (light && dark)
      row.iconPath = { light: Uri.parse(light), dark: Uri.parse(dark) };
    row.command = {
      command: "spook.iconActions",
      arguments: [generation, node.id],
      title: "Use Icon",
    };
    return row;
  }

  function branches(items: IconGroup[]) {
    for (const group of items) groups.add(group);
    return items;
  }

  async function children(parent?: Node): Promise<Node[]> {
    if (!home?.iconCatalog) return [];
    const version = generation;
    let choices: IconChoice[];
    if (parent) {
      if (!("choices" in parent) || !groups.has(parent)) return [];
      choices = parent.choices;
    } else {
      catalog ??= home.iconCatalog(force).then(iconBrowser);
      force = false;
      const browser = await catalog.catch(() => undefined);
      if (version !== generation) return [];
      if (!browser) {
        catalog = undefined;
        view.message = "Could not load icons. Refresh to try again.";
        return [];
      }
      if (!filter) {
        view.message = browser.sets.length
          ? undefined
          : "This home returned no icons.";
        return branches(browser.sets);
      }
      choices = browser.search(filter);
      view.message = choices.length
        ? undefined
        : "No matching icons. Try another name, keyword or set.";
      if (!choices.length) return [];
    }
    const pages = iconPages(choices, !!filter);
    if (!filter && pages.length > 1) return branches(pages);
    // Show the best search results immediately. Further pages stay lazy.
    const first = pages[0].choices;
    const drawings = await home
      .icons?.(first.map(({ id }) => id))
      .catch(() => undefined);
    if (version !== generation) return [];
    const rows = first.map((choice) => {
      const leaf = { ...choice, drawing: drawings?.get(choice.id) };
      leaves.set(choice.id, leaf);
      return leaf;
    });
    return [...rows, ...branches(pages.slice(1))];
  }

  const view = window.createTreeView<Node>("spook.icons", {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getChildren: children,
      getTreeItem: item,
      resolveTreeItem(row, node) {
        if ("id" in node && leaves.get(node.id) === node) {
          const theme = window.activeColorTheme.kind;
          const dark =
            theme === ColorThemeKind.Dark ||
            theme === ColorThemeKind.HighContrast;
          row.tooltip = iconTooltip(
            node.id,
            iconImage(node.drawing, dark, 48),
            node.keywords,
          );
        }
        return row;
      },
    },
  });

  view.message = "Connect to Home Assistant to browse icons.";

  function redraw(query: string) {
    ++generation;
    leaves.clear();
    groups = new WeakSet();
    filter = query;
    view.description = filter || undefined;
    void commands.executeCommand("setContext", "spook.iconsFiltered", !!filter);
    changes.fire();
  }

  async function insert(node: Leaf) {
    const editor = window.activeTextEditor;
    const doc = editor?.document;
    if (!editor || !doc || editor.selections.length !== 1) {
      void window.showInformationMessage(
        "Open a Home Assistant YAML file and place the cursor in an icon value.",
      );
      return;
    }
    const version = doc.version;
    const selection = editor.selection;
    const cursor = doc.offsetAt(selection.active);
    const source = await resolve(doc, cursor);
    if (
      leaves.get(node.id) !== node ||
      editor !== window.activeTextEditor ||
      !editor.selection.isEqual(selection) ||
      doc.version !== version ||
      doc.isClosed
    )
      return;
    if (
      !source?.data?.iconCatalog ||
      source.data.iconCatalog !== home?.iconCatalog ||
      !source.current()
    ) {
      void window.showInformationMessage(
        "Open a managed document or a configuration file linked to this home.",
      );
      return;
    }
    const span = iconPosition(doc.getText(), cursor);
    if (
      !span ||
      doc.offsetAt(selection.start) < span.start ||
      doc.offsetAt(selection.end) > span.end
    ) {
      void window.showInformationMessage(
        "Place the cursor in a literal icon value first.",
      );
      return;
    }
    const range = new Range(
      doc.positionAt(span.start),
      doc.positionAt(span.end),
    );
    if (!(await editor.edit((builder) => builder.replace(range, node.id))))
      void window.showWarningMessage(
        "The icon could not be inserted. Check that the editor is writable.",
      );
  }

  async function copy(node: Leaf) {
    await env.clipboard.writeText(node.id);
    window.setStatusBarMessage("$(check) Copied " + node.id, 2500);
  }

  context.subscriptions.push(
    view,
    changes,
    commands.registerCommand("spook.showIcons", () =>
      commands.executeCommand("spook.icons.focus"),
    ),
    commands.registerCommand("spook.filterIcons", async () => {
      await commands.executeCommand("spook.icons.focus");
      if (!home?.iconCatalog) return;
      const version = generation;
      const value = await window.showInputBox({
        title: "Filter Home Assistant Icons",
        placeHolder: "Name, keyword or set, such as mdi:lamp or spook:",
        value: filter,
        validateInput: (text) =>
          text.length > 200 ? "Use a shorter filter." : undefined,
      });
      if (value !== undefined && version === generation) redraw(value.trim());
    }),
    commands.registerCommand("spook.clearIconFilter", () => redraw("")),
    commands.registerCommand("spook.refreshIcons", () => {
      catalog = undefined;
      force = true;
      redraw(filter);
    }),
    commands.registerCommand("spook.copyIconId", (node?: Leaf) => {
      if (node && leaves.get(node.id) === node) return copy(node);
    }),
    commands.registerCommand("spook.insertIcon", (node?: Leaf) => {
      if (node && leaves.get(node.id) === node) return insert(node);
    }),
    commands.registerCommand(
      "spook.iconActions",
      async (version: number, id: string) => {
        const node = leaves.get(id);
        if (version !== generation || !node) return;
        const action = await window.showQuickPick(
          ["Insert Icon", "Copy Icon ID"],
          { title: id },
        );
        if (leaves.get(id) !== node) return;
        if (action === "Insert Icon") return insert(node);
        if (action === "Copy Icon ID") return copy(node);
      },
    ),
    {
      dispose() {
        ++generation;
        leaves.clear();
        home = undefined;
      },
    },
  );
  return {
    connect(remote?: Remote, data?: HomeData) {
      home = remote && data;
      catalog = undefined;
      force = false;
      view.message = !remote
        ? "Connect to Home Assistant to browse icons."
        : !home?.iconCatalog
          ? "Update Spook and reconnect to browse icons."
          : undefined;
      redraw("");
    },
  };
}
