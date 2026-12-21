import { t } from "../i18n.ts";
import {
  commands,
  env,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type WebviewPanel,
} from "vscode";
import type { ConnectionHost } from "./controller.ts";
import {
  confirmationAddress,
  displayName,
  homeHost,
  studioHome,
  type Home,
} from "./home.ts";
import { welcomeHtml } from "./welcome-html.ts";

export function welcomePage(
  context: ExtensionContext,
  host: ConnectionHost,
  connect: (home?: Home) => Promise<void>,
) {
  let current: WebviewPanel | undefined;
  context.subscriptions.push({ dispose: () => current?.dispose() });
  return function show() {
    if (current) {
      current.reveal();
      return;
    }
    const media = Uri.joinPath(context.extensionUri, "media");
    const panel = window.createWebviewPanel(
      "spook.welcome",
      t("Welcome to Spook"),
      window.activeTextEditor?.viewColumn ?? 1,
      { enableScripts: true, localResourceRoots: [media] },
    );
    current = panel;
    panel.iconPath = Uri.joinPath(media, "happy-dark.svg");
    const { webview } = panel;
    let stop: (() => void) | undefined;
    let revision = 0;
    let busy = false;
    const entries = new Map<string, Home>();
    const allowed = () =>
      current === panel && panel.visible && workspace.isTrusted;
    function send(data: unknown) {
      if (current === panel) void webview.postMessage(data);
    }
    function add(item: Home, nearby: boolean, sharedHost = false) {
      if (
        !allowed() ||
        entries.size >= 64 ||
        [...entries.values()].some((entry) => entry.home === item.home)
      )
        return;
      // Only a random handle crosses back from the webview. Keep session details
      // and paths private unless a shared host needs disambiguation.
      const id = crypto.randomUUID();
      const address = sharedHost
        ? confirmationAddress(item.home)
        : homeHost(item.home);
      entries.set(id, item);
      send({
        id,
        nearby,
        name: displayName(item.name, address),
        address: item.home === studioHome ? t("Home Assistant app") : address,
      });
    }
    async function refresh() {
      const generation = ++revision;
      stop?.();
      stop = undefined;
      entries.clear();
      send({ reset: true });
      if (!allowed()) return;
      try {
        const saved = (await host.savedHomes?.()) ?? [];
        if (generation !== revision) return;
        const hosts = new Set<string>();
        const shared = new Set<string>();
        for (const { home } of saved) {
          const host = homeHost(home);
          if (hosts.has(host)) shared.add(host);
          hosts.add(host);
        }
        for (const item of saved)
          add(item, false, shared.has(homeHost(item.home)));
      } catch {
        send({
          notice: t(
            "Could not load saved homes. You can still connect by address.",
          ),
        });
      }
      if (generation !== revision || !allowed() || !host.discoverHomes) return;
      try {
        stop = host.discoverHomes(
          (item) => {
            if (generation === revision) add(item, true);
          },
          () => {
            if (generation === revision) stop = undefined;
          },
        );
      } catch {
        // Discovery is optional. Saved homes and manual sign-in still work.
      }
    }
    panel.onDidDispose(() => {
      stop?.();
      current = undefined;
    });
    panel.onDidChangeViewState(() => {
      if (!panel.visible) {
        revision++;
        stop?.();
        stop = undefined;
        entries.clear();
      }
      // VS Code recreates the hidden webview and sends ready on reveal.
    });
    webview.onDidReceiveMessage(async (message: unknown) => {
      if (current !== panel || !panel.visible || typeof message !== "string")
        return;
      if (message === "ready") {
        await refresh();
        return;
      }
      if (message === "star") {
        await env.openExternal(Uri.parse("https://github.com/frenck/spook"));
        return;
      }
      if (message === "guide") {
        await commands.executeCommand(
          "workbench.action.openWalkthrough",
          "frenck.spook#gettingStarted",
        );
        return;
      }
      if (message === "settings") {
        await commands.executeCommand(
          "workbench.action.openSettings",
          "spook.sidebar.showWelcome",
        );
        return;
      }
      const selected = entries.get(message);
      if (busy || (message !== "connect" && (!selected || !allowed()))) return;
      busy = true;
      try {
        await connect(selected);
      } finally {
        busy = false;
      }
    });
    webview.html = welcomeHtml(
      crypto.randomUUID(),
      webview.cspSource,
      (file) => webview.asWebviewUri(Uri.joinPath(media, file)).toString(),
      host.desktop,
    );
  };
}
