import { countText, t } from "../i18n.ts";
import {
  commands,
  env,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type WebviewPanel,
} from "vscode";
import { awayNotice, awayState, type Away } from "./away.ts";
import type { ConnectionHost } from "./controller.ts";
import { homeContents } from "./home-contents.ts";
import type { Remote } from "./session.ts";
import {
  confirmationAddress,
  displayName,
  homeHost,
  studioHome,
  type Home,
} from "./home.ts";
import { welcomeHtml } from "./welcome-html.ts";

// What the connected page can start, and what the home has to know for it.
const offers = {
  openAutomation: "automation.open",
  openScript: "script.open",
  openScene: "scene.open",
  openDashboard: "dashboard.open",
  openWorkspace: "editor.configuration_files",
};

export function welcomePage(
  context: ExtensionContext,
  host: ConnectionHost,
  connect: (home?: Home) => Promise<void>,
) {
  let current: WebviewPanel | undefined;
  let remote: Remote | undefined;
  let away: Away | undefined;
  let contents: { remote: Remote; text: string } | undefined;
  let counting: Remote | undefined;
  let changed: (() => void) | undefined;
  context.subscriptions.push({ dispose: () => current?.dispose() });

  // The page is told in place, also when it is not the one that connected.
  // One that is hidden stays hidden, and asks again when somebody looks.
  function update(connected?: Remote, lost?: Away) {
    remote = connected;
    away = lost;
    // Counts from before a drop are from this home. Anything else is private.
    if (contents?.remote.home !== (connected ?? lost)?.home)
      contents = undefined;
    changed?.();
  }

  // Undefined without a home to show, which is where connecting starts.
  function homeView() {
    if (remote) {
      const known = contents?.remote === remote ? contents.text : "";
      return {
        title: t("Connected to {0}", remote.name),
        detail: remote.starting ? t("{0} is starting", remote.name) : known,
        away: false,
        offers: Object.entries(offers)
          .filter(([, capability]) =>
            remote?.client.result.capabilities.includes(capability),
          )
          .map(([id]) => id),
      };
    }
    // Waiting for the first connection, there is nothing from before.
    if (away?.since === undefined) return;
    return {
      title: awayState(away),
      detail: [contents?.text, awayNotice(away)].filter(Boolean).join(" · "),
      away: true,
    };
  }

  async function count(connected: Remote) {
    if (counting === connected) return;
    counting = connected;
    const text = await homeContents(connected).catch(() => "");
    if (remote !== connected) return;
    contents = { remote: connected, text };
    changed?.();
  }

  function show() {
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
    let view: "start" | "home" | undefined;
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
    function clear() {
      revision++;
      stop?.();
      stop = undefined;
      entries.clear();
    }
    async function refresh(again = false) {
      const home = workspace.isTrusted ? homeView() : undefined;
      if (home) {
        if (view !== "home") clear();
        view = "home";
        send({ view, ...home });
        if (remote && !remote.starting && contents?.remote !== remote)
          void count(remote);
        return;
      }

      // The list of homes stays as it is while somebody may be using it.
      if (view === "start" && !again) {
        send({ notice: away ? awayState(away) : "" });
        return;
      }
      view = "start";
      clear();
      const generation = revision;
      send({ reset: true });
      send({
        view,
        title: t("Welcome to Spook"),
        detail: "",
        away: false,
      });
      if (!allowed()) return;
      if (away) send({ notice: awayState(away) });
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
      // Every home that answers counts, also one that is in the list already.
      const found = new Set<string>();
      send({ looking: t("Looking for homes on your network…") });
      try {
        stop = host.discoverHomes(
          (item) => {
            if (generation !== revision) return;
            found.add(item.home);
            add(item, true);
          },
          () => {
            if (generation !== revision) return;
            stop = undefined;
            send({
              looking: found.size
                ? countText(
                    found.size,
                    "Found {0} home on your network.",
                    "Found {0} homes on your network.",
                  )
                : t("No homes found on your network."),
            });
          },
        );
      } catch {
        // Discovery is optional. Saved homes and manual sign-in still work.
        send({ looking: t("Could not look for homes on your network.") });
      }
    }
    changed = () => {
      if (panel.visible) void refresh();
    };
    panel.onDidDispose(() => {
      stop?.();
      current = undefined;
      changed = undefined;
    });
    panel.onDidChangeViewState(() => {
      if (!panel.visible) clear();
      // VS Code recreates the hidden webview and sends ready on reveal.
    });
    webview.onDidReceiveMessage(async (message: unknown) => {
      if (current !== panel || !panel.visible || typeof message !== "string")
        return;
      if (message === "ready") {
        await refresh(true);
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
      if (message === "hallway") {
        await commands.executeCommand("spook.tryHallway");
        return;
      }
      if (message === "settings") {
        await commands.executeCommand(
          "workbench.action.openSettings",
          "spook.sidebar.showWelcome",
        );
        return;
      }
      if (message === "showPanel" || message === "tryAgain") {
        await commands.executeCommand("spook." + message);
        return;
      }
      if (Object.hasOwn(offers, message)) {
        if (remote && allowed())
          await commands.executeCommand("spook." + message);
        return;
      }
      const selected = entries.get(message);
      const known = message === "connect" || message === "another";
      if (busy || (!known && (!selected || !allowed()))) return;
      busy = true;
      try {
        if (message !== "connect") return await connect(selected);
        const home = await host.askAddress?.();
        if (home) await connect({ home });
      } finally {
        busy = false;
      }
    });
    webview.html = welcomeHtml(
      crypto.randomUUID(),
      webview.cspSource,
      (file) => webview.asWebviewUri(Uri.joinPath(media, file)).toString(),
      host.inStudio ? "studio" : host.desktop ? "desktop" : "web",
    );
  }
  return { show, update };
}
