import "./initialize-i18n.ts";

import { commands, type ExtensionContext, Uri, window } from "vscode";

import { accountGuard } from "./connection/account.ts";
import { askAccount } from "./connection/account-question.ts";
import { manualAddress } from "./connection/address.ts";
import { showAgentTools, showAssistance } from "./connection/assistance.ts";
import type { Away } from "./connection/away.ts";
import { openHome } from "./connection/browser.ts";
import {
  connectionController,
  type ConnectionHost,
} from "./connection/controller.ts";
import { registerConnectionDetails } from "./connection/details/commands.ts";
import {
  connectionFacts,
  registerProblemReport,
  whereItRuns,
} from "./connection/details/problem.ts";
import { type Home, studioHome } from "./connection/home.ts";
import { homeName, onHomeNames } from "./connection/home-name.ts";
import { openHomeTab } from "./connection/integrated-browser.ts";
import { joinedHomes } from "./connection/joined.ts";
import { registerMcp } from "./connection/mcp/provider.ts";
import { firstMcpSetup, showMcpStatus } from "./connection/mcp/status.ts";
import { homeMenu } from "./connection/menu.ts";
import type { Remote } from "./connection/session.ts";
import { connectionStatus } from "./connection/status-bar.ts";
import { welcomePage } from "./connection/welcome.ts";
import { openConfigurationFolder } from "./editor/configuration-folder/open.ts";
import { studioSaveStatus } from "./editor/configuration-folder/save-status.ts";
import { registerDocuments } from "./editor/documents.ts";
import { editorAPI } from "./editor/drafts/api.ts";
import type { DocumentKind } from "./editor/drafts/draft.ts";
import { versionKeeper } from "./editor/drafts/history/keeper.ts";
import { memoryVersions } from "./editor/drafts/history/memory-store.ts";
import { sidebarWelcome } from "./editor/explore/tree/welcome.ts";
import { chooseDocument } from "./editor/workspace/choose-document.ts";
import {
  configurationScheme,
  workspaceHome,
} from "./editor/workspace/home-workspace.ts";
import { recentDocuments } from "./editor/workspace/recent.ts";
import { t } from "./i18n.ts";
import { note, openLog } from "./log.ts";
import { initializeGhosts } from "./pages/ghost.ts";
import { registerWebHandoff } from "./web/handoff.ts";
import { pickWebHome, registerWebSignOut, renameWebHome } from "./web/homes.ts";
import { registerWebSignIn } from "./web/sign-in.ts";

// What a menu or a button can offer, and what the Spook of the home has to know
// for that.
const abilities: Record<string, string[]> = {
  "spook.canFindEntityRuns": ["entity.runs"],
  "spook.canAskWhy": ["entity.why"],
  "spook.canAskWhyNot": ["automation.why_not"],
  "spook.canTry": ["editor.dry_run"],
  "spook.canRunNow": ["editor.dry_run", "editor.run_now"],
  "spook.canFindHome": ["editor.find"],
  "spook.canCategorize": ["editor.change_category"],
  "spook.canEditCategory": ["editor.edit_category"],
  "spook.canChangeDashboardIcon": ["dashboard.icon"],
  "spook.canChangeIcon": ["editor.change_icon"],
  "spook.canLabel": ["editor.change_labels"],
};

function setContext(key: string, value: boolean) {
  void commands.executeCommand("setContext", key, value);
}

export function register(context: ExtensionContext, host: ConnectionHost) {
  initializeGhosts(Uri.joinPath(context.extensionUri, "media"));
  const keeper = versionKeeper(host.versions ?? memoryVersions());
  context.subscriptions.push(keeper);
  // Every way a sign-in ends comes through these two, whoever ended it.
  async function forgetVersions(home: string) {
    try {
      await keeper.forget(home);
    } catch {
      void window.showWarningMessage(
        t(
          "Could not delete the earlier versions of {0} from this device.",
          homeName(home),
        ),
      );
    }
  }
  async function hideVersions(home: string) {
    // Without the keychain there is nothing to read either.
    await keeper.hide(home).catch(() => undefined);
  }
  const folder =
    workspaceHome(context, configurationScheme) ?? workspaceHome(context);
  const recent = recentDocuments(context);
  const version: string = context.extension.packageJSON.version;
  const status = connectionStatus(folder, version);
  const output = window.createOutputChannel("Spook", { log: true });
  const surroundings = whereItRuns(version, !!host.inStudio);
  context.subscriptions.push(output, openLog(output));
  note("started", surroundings);
  if (host.inStudio) studioSaveStatus(context);

  const {
    session,
    start,
    select,
    disconnect,
    linked,
    startup,
    disconnected,
    forget,
    tryAgain,
  } = connectionController(
    context,
    host,
    folder,
    display,
    accountGuard(context.workspaceState, {
      hasDrafts: (home) => hasDrafts(home),
      active: (home): boolean => session.current?.home === home,
      confirm: askAccount,
      switched: (home) => forget(home),
      signedIn: keeper.signedIn,
      former: (home) =>
        Object.entries(joinedHomes(context.globalState))
          .filter(([, into]) => into === home)
          .map(([old]) => old),
    }),
    (home, certain) =>
      void (certain ? forgetVersions(home) : hideVersions(home)),
  );
  const welcome = welcomePage(context, host, connect);
  const terminal = host.registerTerminal?.(
    context,
    () => session.current,
    startup,
  );
  context.subscriptions.push(
    commands.registerCommand("spook.openHomeTerminal", () => terminal?.open()),
  );
  if (window.registerTerminalProfileProvider)
    context.subscriptions.push(
      window.registerTerminalProfileProvider("spook.homeTerminal", {
        provideTerminalProfile(token) {
          if (terminal) return terminal.provide(token);
          void window.showInformationMessage(
            t(
              "Open this profile in desktop VS Code connected directly to Home Assistant.",
            ),
          );
          return undefined;
        },
      }),
    );
  const mcp = registerMcp(context, () => session.current, host.mcpProxy);
  const setupMcp = firstMcpSetup(context, () => session.current, mcp.status);
  const updateDetails = registerConnectionDetails(
    context,
    () => session.current,
    host.desktop,
    disconnect,
    host.savedSignOut,
  );
  registerProblemReport(context, () => session.current, surroundings);

  // What is on the screen now.
  let shown: Remote | undefined;
  let lost: Away | undefined;

  async function choose(kind?: DocumentKind) {
    const remote = session.current ?? (await select());
    if (!remote) return;
    return chooseDocument(remote, kind, recent, () => session.current);
  }

  let selecting = false;
  async function connect(requested?: Home) {
    // The controller shares a pending picker. Only one caller should open
    // the workspace, and an unanswered new-window offer must not block a switch.
    if (selecting) return;
    selecting = true;
    const remote = await select(requested, { again: connect }).finally(() => {
      selecting = false;
    });
    if (remote && host.desktop)
      await openHomeTab(remote, () => session.current, true);
    return remote;
  }

  async function menu() {
    if (lost) return tryAgain();
    if (!session.current) return connect();
    const remote = session.current;
    // A pasted token is not remembered, and neither is a name for its home.
    const saved = host.desktop ? [] : ((await host.savedHomes?.()) ?? []);
    const command = await homeMenu(
      remote,
      host.desktop,
      saved.some(({ home }) => home === remote.home),
    );
    if (command === "spook.renameHome") return host.renameHome?.(remote.home);
    if (command && session.current === remote)
      await commands.executeCommand(command);
  }

  context.subscriptions.push(
    status.item,
    onHomeNames(() => status.show(shown, lost)),
    commands.registerCommand("spook.connection", menu),
    commands.registerCommand("spook.remoteHome", menu),
    commands.registerCommand("spook.aiAssistance", () =>
      showAssistance(
        context,
        () => session.current,
        mcp.status,
        assistanceContext,
      ),
    ),
    commands.registerCommand("spook.mcpStatus", async () => {
      const remote = session.current;
      if (remote)
        await showMcpStatus(
          remote,
          await mcp.status(),
          () => session.current,
          () => showAgentTools(remote, () => session.current),
        );
    }),
    commands.registerCommand("spook.showPanel", async () => {
      await commands.executeCommand("setContext", "spook.panelAvailable", true);
      await commands.executeCommand(
        session.current || lost?.since
          ? "spook.home.focus"
          : "spook.entities.focus",
      );
    }),
    commands.registerCommand("spook.showOutline", () =>
      commands.executeCommand("spook.documentOutline.focus"),
    ),
    commands.registerCommand("spook.openHomeTab", () => {
      if (session.current)
        return openHomeTab(session.current, () => session.current);
    }),
    commands.registerCommand("spook.openHome", async () => {
      if (!session.current) return;
      try {
        await openHome(session.current.home);
      } catch {
        void window.showErrorMessage(
          t("Check the Home Assistant browser address."),
        );
      }
    }),
    commands.registerCommand("spook.openConfigurationFolder", async () => {
      const remote = session.current ?? (await select());
      if (remote)
        await openConfigurationFolder(
          context,
          remote,
          () => session.current,
          hasDrafts,
        );
    }),
    commands.registerCommand("spook.connect", () => connect()),
    commands.registerCommand("spook.disconnect", () => disconnect()),
  );
  const { updateLiveHome, depart, hasDrafts, keepBoth, assistanceContext } =
    registerDocuments(context, {
      home: editorAPI(() => session.current, choose),
      select,
      startup,
      connectLinked: linked,
      recent,
      keeper,
      handoff: host.registerHandoff,
      welcomeVisible: sidebarWelcome(context, disconnected, welcome.show)
        .visible,
      inStudio: host.inStudio,
    });

  // A drop is noted where its reason is known.
  function noteConnection(remote?: Remote, away?: Away) {
    if (remote) note("connected", connectionFacts(remote));
    else if (!away && (shown || lost)) note("disconnected", {});
  }

  let firstConnection = true;
  // Everything above it is there by now: nothing gets displayed before `start`.
  function display(remote?: Remote, away?: Away) {
    status.show(remote, away);
    setContext("spook.reconnecting", !!away && away.state !== "stopped");
    setContext(
      "spook.notAnswering",
      away?.state === "unanswered" || away?.state === "stopped",
    );
    updateDetails(remote, away);
    welcome.update(remote, away);
    // Trying again, or finishing the start, moves nothing else on the screen.
    const waiting = !remote && away && (lost || away.since === undefined);
    const started = remote && remote === shown;
    if (!waiting && !started) noteConnection(remote, away);
    shown = remote;
    lost = away;
    if (waiting || started) return updateLiveHome(remote, away);

    if (firstConnection && remote) {
      firstConnection = false;
      // Opening the configuration folder restarts the extension host.
      if (
        host.desktop &&
        !selecting &&
        folder?.root.scheme === configurationScheme &&
        folder.home === remote.home
      )
        void openHomeTab(remote, () => session.current, true);
    }
    setContext("spook.workspace", !!folder && remote?.home === folder.home);
    // Studio Code Server has the folder itself, so it needs no other way to it.
    setContext("spook.folderIsLocal", remote?.home === studioHome);
    if (remote) setContext("spook.panelAvailable", true);
    const known = remote?.client.result.capabilities ?? [];
    for (const [key, needed] of Object.entries(abilities))
      setContext(
        key,
        needed.every((capability) => known.includes(capability)),
      );
    terminal?.refresh(remote);
    mcp.update(remote);
    setupMcp(remote);
    updateLiveHome(remote, away);
    setContext("spook.connected", !!remote);
    // What a home showed stays until a goodbye, so its views do too.
    setContext("spook.hasHome", !!(remote || away));
  }

  start();
  return {
    disconnect,
    depart,
    forgetVersions,
    hideVersions,
    keepBoth,
    connect,
    current: () => session.current,
  };
}

export function activate(context: ExtensionContext) {
  const { signIn, sessions } = registerWebSignIn(context);
  function access(home: string, token?: string) {
    const watch = token && sessions.repairWatch(home);
    return token && watch ? { token, watch } : token;
  }
  const { disconnect, depart } = register(context, {
    desktop: false,
    registerHandoff: registerWebHandoff,
    async signIn(home, signal, stage) {
      return access(home.home, await signIn(home, signal, stage));
    },
    savedHomes: async () => sessions.homes(),
    renameHome: async (home) => renameWebHome(sessions, home),
    tellSharedName: async (home, others) =>
      sessions.tellSharedName(home, others),
    pick: () => pickWebHome(sessions),
    askAddress: (home) => manualAddress(home, "web"),
    refresh: async (home, signal) =>
      access(home, await sessions.resume(home, signal)),
  });
  registerWebSignOut(context, sessions, disconnect, depart);
}
