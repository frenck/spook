import "./initialize-i18n.ts";
import { t } from "./i18n.ts";
import { note, openLog } from "./log.ts";
import { initializeGhosts } from "./pages/ghost.ts";
import { sidebarWelcome } from "./editor/explore/tree/welcome.ts";
import { welcomePage } from "./connection/welcome.ts";
import { manualAddress } from "./connection/address.ts";
import { accountGuard } from "./connection/account.ts";
import { awayNotice, awayState, type Away } from "./connection/away.ts";
import { registerWebHandoff } from "./web/handoff.ts";
import { registerWebSignIn } from "./web/sign-in.ts";
import { homeMenu } from "./connection/menu.ts";
import { recentDocuments } from "./editor/workspace/recent.ts";
import { showAssistance, showAgentTools } from "./connection/assistance.ts";
import { showMcpStatus, firstMcpSetup } from "./connection/mcp/status.ts";
import { registerMcp } from "./connection/mcp/provider.ts";
import { openHomeTab } from "./connection/integrated-browser.ts";
import { openHome } from "./connection/browser.ts";
import { registerConnectionDetails } from "./connection/details/commands.ts";
import {
  connectionFacts,
  registerProblemReport,
  whereItRuns,
} from "./connection/details/problem.ts";
import {
  connectionController,
  type ConnectionHost,
} from "./connection/controller.ts";
import { pickWebHome, registerWebSignOut, renameWebHome } from "./web/homes.ts";
import {
  commands,
  StatusBarAlignment,
  Uri,
  window,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "./connection/session.ts";
import { studioHome, type Home } from "./connection/home.ts";
import { homeName, onHomeNames, whereIs } from "./connection/home-name.ts";
import { joinedHomes } from "./connection/joined.ts";
import { studioSaveStatus } from "./editor/configuration-folder/save-status.ts";
import {
  documentChoices,
  noneFound,
} from "./editor/workspace/document-picker.ts";
import { newCommand } from "./editor/drafts/create-editor.ts";
import {
  configurationScheme,
  sameLabel,
  workspaceHome,
} from "./editor/workspace/home-workspace.ts";
import { openConfigurationFolder } from "./editor/configuration-folder/open.ts";
import { registerDocuments } from "./editor/documents.ts";
import { takingItsTime } from "./editor/taking-its-time.ts";
import type { DocumentKind } from "./editor/drafts/draft.ts";
import { versionKeeper } from "./editor/drafts/history/keeper.ts";
import { memoryVersions } from "./editor/drafts/history/memory-store.ts";
import { editorAPI } from "./editor/drafts/api.ts";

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
  const status = window.createStatusBarItem(
    "spook.connection",
    StatusBarAlignment.Left,
    90,
  );
  status.name = t("Spook connection");
  status.command = "spook.connection";
  const version: string = context.extension.packageJSON.version;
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
    accountGuard(
      context.workspaceState,
      (home) => hasDrafts(home),
      (home): boolean => session.current?.home === home,
      async (home, name, legacy) => {
        const choice = legacy ? t("Use This Account") : t("Switch Account");
        return (
          (await window.showWarningMessage(
            legacy
              ? t("Use this account with existing local drafts?")
              : t("Switch the Home Assistant account for this workspace?"),
            {
              modal: true,
              detail: [
                home === studioHome ? "Studio Code Server" : whereIs(home),
                name,
                legacy
                  ? t(
                      "These drafts were created before Spook recorded their account. Continue only if they belong to this account. Live checks can send draft content to Home Assistant.",
                    )
                  : t("This workspace will use the new account for this home."),
              ].join("\n\n"),
            },
            choice,
          )) === choice
        );
      },
      (home) => forget(home),
      keeper.signedIn,
      (home) =>
        Object.entries(joinedHomes(context.globalState))
          .filter(([, into]) => into === home)
          .map(([old]) => old),
    ),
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

  function details(remote: Remote) {
    const { client, home, address } = remote;
    return [
      home === studioHome ? "Studio Code Server" : address,
      `Home Assistant ${client.homeassistant} · Spook ${client.result.version} · Extension ${version} · Protocol ${client.result.protocol}`,
    ].join("\n");
  }

  function setContext(key: string, value: boolean) {
    void commands.executeCommand("setContext", key, value);
  }

  // The status bar is the one place that is always there, so it always says
  // how the connection is. Only somebody who asked sees something turn.
  function showStatus(remote?: Remote, away?: Away) {
    if (remote) {
      status.text = remote.starting
        ? `$(remote) ${t("{0} is starting", homeName(remote))}`
        : `$(remote) ${homeName(remote)}`;
      status.tooltip = details(remote);
    } else if (away) {
      const state = awayState(away);
      const asks = away.state === "unanswered" || away.state === "stopped";
      status.text = away.trying
        ? "$(loading~spin) " + t("Reconnecting to {0}", homeName(away))
        : "$(debug-disconnect) " + (asks ? t("{0}. Try Again", state) : state);
      status.tooltip = [
        away.since === undefined ? state : awayNotice(away),
        t("Select to try again now."),
      ].join("\n");
    } else {
      status.text = "$(debug-disconnect) Spook: " + t("Disconnected");
      status.tooltip = t("Connect to Home Assistant");
    }
    // VS Code says the name of the home itself in a window of its folder.
    // Keep our own item for local projects and connection failures, and for a
    // home that goes by another name since then: VS Code keeps the first one.
    if (
      folder?.root.scheme === configurationScheme &&
      remote?.home === folder.home &&
      !remote.starting &&
      sameLabel(folder.root, homeName(remote))
    )
      status.hide();
    else status.show();

    setContext("spook.reconnecting", !!away && away.state !== "stopped");
    setContext(
      "spook.notAnswering",
      away?.state === "unanswered" || away?.state === "stopped",
    );
  }

  // A drop is noted where its reason is known.
  function noteConnection(remote?: Remote, away?: Away) {
    if (remote) note("connected", connectionFacts(remote));
    else if (!away && (shown || lost)) note("disconnected", {});
  }

  let firstConnection = true;
  let shown: Remote | undefined;
  let lost: Away | undefined;
  function display(remote?: Remote, away?: Away) {
    showStatus(remote, away);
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
    setContext(
      "spook.canFindEntityRuns",
      !!remote?.client.result.capabilities.includes("entity.runs"),
    );
    setContext(
      "spook.canAskWhy",
      !!remote?.client.result.capabilities.includes("entity.why"),
    );
    setContext(
      "spook.canAskWhyNot",
      !!remote?.client.result.capabilities.includes("automation.why_not"),
    );
    setContext(
      "spook.canTry",
      !!remote?.client.result.capabilities.includes("editor.dry_run"),
    );
    setContext(
      "spook.canRunNow",
      ["editor.dry_run", "editor.run_now"].every((needed) =>
        remote?.client.result.capabilities.includes(needed),
      ),
    );
    setContext(
      "spook.canFindHome",
      !!remote?.client.result.capabilities.includes("editor.find"),
    );
    setContext(
      "spook.canCategorize",
      !!remote?.client.result.capabilities.includes("editor.change_category"),
    );
    setContext(
      "spook.canEditCategory",
      !!remote?.client.result.capabilities.includes("editor.edit_category"),
    );
    setContext(
      "spook.canChangeDashboardIcon",
      !!remote?.client.result.capabilities.includes("dashboard.icon"),
    );
    setContext(
      "spook.canChangeIcon",
      !!remote?.client.result.capabilities.includes("editor.change_icon"),
    );
    setContext(
      "spook.canLabel",
      !!remote?.client.result.capabilities.includes("editor.change_labels"),
    );
    terminal?.refresh(remote);
    mcp.update(remote);
    setupMcp(remote);
    updateLiveHome(remote, away);
    setContext("spook.connected", !!remote);
    // What a home showed stays until a goodbye, so its views do too.
    setContext("spook.hasHome", !!(remote || away));
  }

  async function choose(kind?: DocumentKind) {
    const remote = session.current ?? (await select());
    if (!remote) return;
    const { items, missing } = await takingItsTime(
      documentChoices(
        remote,
        kind,
        recent.list(remote.home),
        recent.pins(remote.home),
      ),
    );
    if (session.current !== remote) return;
    if (missing.length) {
      void window.showWarningMessage(
        t("Could not list {0} on {1}.", missing.join(", "), homeName(remote)),
      );
      if (!items.length) return;
    }
    if (!items.length) {
      void window.showInformationMessage(noneFound(kind, homeName(remote)));
      return;
    }
    const title = kind ? kind[0].toUpperCase() + kind.slice(1) : "Item";
    // Newer hosts keep the prompt visible while filtering. Older hosts
    // ignore it, so keep the title and search placeholder self-contained.
    const options = {
      title: `${t("Open {0}", t(title))} · ${homeName(remote)}`,
      prompt: t(
        "Managed drafts stay local until you choose Save to Home Assistant (Ctrl+S or ⌘S). Linked YAML saves to the workspace.",
      ),
      placeHolder: !kind
        ? t(
            "Search by name, label, category, type, entity ID or dashboard path",
          )
        : kind === "dashboard"
          ? t("Search by title or URL path")
          : t("Search by name, label, category or entity ID"),
      matchOnDescription: true,
      matchOnDetail: true,
    };
    const selected = await window.showQuickPick(items, options);
    if (!selected || session.current !== remote) return;
    const { documentKind, id } = selected;
    if (!id) {
      await commands.executeCommand(newCommand(documentKind));
      return;
    }
    return {
      home: remote.home,
      ref: { kind: documentKind, id },
      file: selected.file,
      generated: selected.generated,
    };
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
    status,
    onHomeNames(() => showStatus(shown, lost)),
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
    registerDocuments(
      context,
      editorAPI(() => session.current, choose),
      select,
      startup,
      linked,
      recent,
      keeper,
      host.registerHandoff,
      sidebarWelcome(context, disconnected, welcome.show).visible,
      host.inStudio,
    );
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
