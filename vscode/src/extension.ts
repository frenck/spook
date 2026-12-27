import { type ExtensionContext, Uri, window } from "vscode";

import { accountGuard } from "./connection/account.ts";
import { askAccount } from "./connection/account-question.ts";
import { connectionCommands, homeSelection } from "./connection/commands.ts";
import { connectionController } from "./connection/controller.ts";
import { registerConnectionDetails } from "./connection/details/commands.ts";
import {
  registerProblemReport,
  whereItRuns,
} from "./connection/details/problem.ts";
import { homeName } from "./connection/home-name.ts";
import { registerHomeTerminal } from "./connection/home-terminal.ts";
import type { ConnectionHost } from "./connection/host.ts";
import { openHomeTab } from "./connection/integrated-browser.ts";
import { joinedHomes } from "./connection/joined.ts";
import { registerMcp } from "./connection/mcp/provider.ts";
import { firstMcpSetup } from "./connection/mcp/status.ts";
import { ConnectionScreen } from "./connection/screen.ts";
import type { Remote } from "./connection/session.ts";
import { connectionStatus } from "./connection/status-bar.ts";
import { welcomePage } from "./connection/welcome.ts";
import { firstFolder } from "./editor/configuration-folder/first-folder.ts";
import { studioSaveStatus } from "./editor/configuration-folder/save-status.ts";
import { registerDocuments } from "./editor/documents.ts";
import { editorAPI } from "./editor/drafts/api.ts";
import type { DocumentKind } from "./editor/drafts/draft.ts";
import { versionKeeper } from "./editor/drafts/history/keeper.ts";
import { memoryVersions } from "./editor/drafts/history/memory-store.ts";
import { sidebarWelcome } from "./editor/explore/tree/welcome.ts";
import { chooseDocument } from "./editor/workspace/choose-document.ts";
import { workspaceHome } from "./editor/workspace/home-workspace.ts";
import { recentDocuments } from "./editor/workspace/recent.ts";
import { t } from "./i18n.ts";
import { note, openLog } from "./log.ts";
import { manifestOf } from "./manifest.ts";
import { initializeGhosts } from "./pages/ghost.ts";

// Everything a desktop and a browser have in common. `host` is what they do
// each in their own way.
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

  const folder = workspaceHome(context);
  const recent = recentDocuments(context);
  const { version } = manifestOf(context);
  const status = connectionStatus(folder, version);
  const output = window.createOutputChannel("Spook", { log: true });
  const surroundings = whereItRuns(version, !!host.inStudio);
  context.subscriptions.push(output, openLog(output));
  note("started", surroundings);
  if (host.inStudio) studioSaveStatus(context);

  const connection = connectionController(
    context,
    host,
    folder,
    // Nothing gets displayed before `start`, all the way below.
    (...now) => screen.update(...now),
    {
      guard: accountGuard(context.workspaceState, {
        hasDrafts: (home) => documents.hasDrafts(home),
        active: (home): boolean => current()?.home === home,
        confirm: askAccount,
        switched: (home) => connection.forget(home),
        signedIn: keeper.signedIn,
        former: (home) =>
          Object.entries(joinedHomes(context.globalState))
            .filter(([, into]) => into === home)
            .map(([old]) => old),
      }),
      signInEnded: (home, certain) =>
        void (certain ? forgetVersions(home) : hideVersions(home)),
    },
  );
  const { session, select, disconnect, startup } = connection;
  const current = () => session.current;

  const opening = firstFolder(context, current, () => documents.hasDrafts());
  const connect = homeSelection(
    connection,
    host.desktop,
    current,
    opening.open,
  );
  const welcome = welcomePage(context, host, connect);
  const terminal = registerHomeTerminal(
    context,
    host,
    current,
    startup,
    folder,
  );
  const mcp = registerMcp(context, current, host.mcpProxy);
  const setupMcp = firstMcpSetup(context, current, mcp.status);
  const updateDetails = registerConnectionDetails(
    context,
    current,
    host.desktop,
    disconnect,
    host.savedSignOut,
  );
  registerProblemReport(context, current, surroundings);

  async function choose(kind?: DocumentKind) {
    const remote = current() ?? (await select());
    if (!remote) return;
    return chooseDocument(remote, kind, recent, current);
  }
  const documents = registerDocuments(context, {
    home: editorAPI(current, choose),
    select,
    startup,
    connectLinked: connection.linked,
    unready: () => screen.unready,
    recent,
    keeper,
    handoff: host.registerHandoff,
    welcomeVisible: sidebarWelcome(
      context,
      connection.disconnected,
      welcome.show,
    ).visible,
    inStudio: host.inStudio,
  });

  // Opening the configuration folder restarts the extension host. Whoever opened
  // it had the home next to the editor before that.
  async function showAgain(remote: Remote) {
    if (connection.isOnIt() || folder?.home !== remote.home) return;
    if (await opening.goOn(remote)) connection.offer(remote);
    if (host.desktop) await openHomeTab(remote, current, true);
  }
  const screen = new ConnectionScreen({
    folder,
    status,
    updateDetails,
    updateWelcome: welcome.update,
    updateDocuments: documents.updateLiveHome,
    arrived: (remote) => void showAgain(remote),
    changeHome(remote) {
      terminal?.refresh(remote);
      mcp.update(remote);
      setupMcp(remote);
    },
  });
  context.subscriptions.push(
    screen,
    connectionCommands(context, {
      host,
      connection,
      current,
      away: () => screen.away,
      unready: () => screen.unready,
      connect,
      mcpStatus: mcp.status,
      assistanceContext: documents.assistanceContext,
      hasDrafts: documents.hasDrafts,
    }),
  );

  connection.start();
  return {
    disconnect,
    depart: documents.depart,
    forgetVersions,
    hideVersions,
    keepBoth: documents.keepBoth,
    connect,
    current,
  };
}
