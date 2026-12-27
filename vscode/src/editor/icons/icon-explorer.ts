import {
  commands,
  type ExtensionContext,
  Uri,
  ViewColumn,
  type WebviewPanel,
  window,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { GalleryView, type IconExplorer } from "./gallery-view.ts";
import { cursorNow } from "./insert-icon.ts";

export function registerIconExplorer(
  context: ExtensionContext,
  resolve: ResolveSource,
) {
  const explorer: IconExplorer = {
    resolve,
    media: Uri.joinPath(context.extensionUri, "media"),
    homeKey: "",
    focus: false,
  };
  let address: string | undefined;
  let sidebar: GalleryView | undefined;
  let tab: GalleryView | undefined;
  let panel: WebviewPanel | undefined;

  function closed(view: GalleryView) {
    if (sidebar === view) sidebar = undefined;
    if (tab === view) panel = tab = explorer.target = undefined;
  }

  function reload() {
    return Promise.all([sidebar?.load(), tab?.load()]);
  }

  context.subscriptions.push(
    window.registerWebviewViewProvider("spook.icons", {
      resolveWebviewView(view) {
        sidebar = new GalleryView(view, explorer, closed);
      },
    }),
    window.onDidChangeActiveColorTheme(() => void reload()),
    commands.registerCommand("spook.openIconBrowser", () => {
      if (!panel?.active) explorer.target = cursorNow();
      if (panel) {
        panel.reveal();
        return tab?.focus();
      }
      explorer.filters = sidebar?.filters;
      panel = window.createWebviewPanel(
        "spook.iconBrowser",
        t("Icons"),
        ViewColumn.Active,
      );
      tab = new GalleryView(panel, explorer, closed);
    }),
    commands.registerCommand("spook.filterIcons", async () => {
      explorer.focus = true;
      await commands.executeCommand("spook.icons.focus");
      if (sidebar?.focus()) explorer.focus = false;
    }),
    commands.registerCommand("spook.refreshIcons", () => {
      const current = panel?.active ? tab : sidebar;
      const other = current === tab ? sidebar : tab;
      return Promise.all([current?.refresh(), other?.load()]);
    }),
    {
      dispose() {
        sidebar?.stop();
        panel?.dispose();
      },
    },
  );
  return {
    connect(remote?: Remote, data?: HomeData) {
      explorer.home = remote && data;
      // The same home that is back keeps its filters.
      if (!remote || remote.home !== address) {
        explorer.homeKey = crypto.randomUUID();
        explorer.target = undefined;
        explorer.filters = undefined;
      }
      address = remote?.home;
      return reload();
    },
  };
}
