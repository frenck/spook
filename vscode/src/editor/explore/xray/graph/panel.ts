import {
  type ExtensionContext,
  ViewColumn,
  type WebviewPanel,
  window,
} from "vscode";

import { validLinkId } from "../../../../connection/entity-link.ts";
import type { Remote } from "../../../../connection/session.ts";
import { ghostFolder } from "../../../../pages/ghost.ts";
import { can } from "../../../../protocol/capabilities.ts";
import { tellTooOld } from "../../../open-update.ts";
import { type GraphOptions, GraphPage } from "./graph-page.ts";

// There is one panel for the graph. Every entity opens in there.
export function registerGraph(context: ExtensionContext) {
  let panel: WebviewPanel | undefined;
  let page: GraphPage | undefined;

  function clear() {
    const previous = panel;
    panel = undefined;
    page = undefined;
    previous?.dispose();
  }
  context.subscriptions.push({ dispose: clear });

  function show() {
    if (panel) {
      panel.reveal(ViewColumn.Beside, true);
      return panel;
    }
    const view = window.createWebviewPanel(
      "spook.xrayGraph",
      "X-ray",
      { viewColumn: ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: ghostFolder(),
      },
    );
    panel = view;
    const messages = view.webview.onDidReceiveMessage((message: unknown) => {
      if (panel === view) return page?.receive(message);
    });
    view.onDidDispose(() => {
      messages.dispose();
      if (panel !== view) return;
      panel = undefined;
      page = undefined;
    });
    return view;
  }

  async function open(options: GraphOptions) {
    const { remote, id, kind = "entity" } = options;
    if (!options.current(remote) || !validLinkId(kind, id)) return;
    if (!can(remote, "xray.browse")) {
      void tellTooOld(remote, "xray");
      return;
    }
    const opened: GraphPage = new GraphPage(
      show(),
      options,
      () => page === opened,
    );
    page = opened;
    await opened.read();
  }

  return {
    open,
    changeHome(remote?: Remote, away?: string) {
      if (!page) return;
      if ((remote?.home ?? away) === page.home) page.changeConnection(remote);
      else clear();
    },
  };
}
