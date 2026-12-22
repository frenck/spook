import "./initialize-i18n.ts";
import { t } from "./i18n.ts";
import { sidebarWelcome } from "./editor/explore/tree/welcome.ts";
import { welcomePage } from "./connection/welcome.ts";
import { accountGuard } from "./connection/account.ts";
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
  connectionController,
  type ConnectionHost,
} from "./connection/controller.ts";
import { pickWebHome, registerWebSignOut } from "./web/homes.ts";
import {
  commands,
  workspace,
  StatusBarAlignment,
  window,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "./connection/session.ts";
import { homeHost, studioHome, type Home } from "./connection/home.ts";
import { documentChoices } from "./editor/workspace/document-picker.ts";
import { newCommand } from "./editor/drafts/create-editor.ts";
import {
  workspaceHome,
  workspaceLabel,
  chooseHomeWorkspace,
  enterHomeWorkspace,
} from "./editor/workspace/home-workspace.ts";
import { registerDocuments } from "./editor/documents.ts";
import type { DocumentKind } from "./editor/drafts/draft.ts";
import { editorAPI } from "./editor/drafts/api.ts";

export function register(context: ExtensionContext, host: ConnectionHost) {
  const folder =
    workspaceHome(context, "spook-config") ?? workspaceHome(context);
  const recent = recentDocuments(context);
  const status = window.createStatusBarItem(
    "spook.connection",
    StatusBarAlignment.Left,
    90,
  );
  status.name = t("Spook connection");
  status.command = "spook.connection";
  const version: string = context.extension.packageJSON.version;

  const { session, start, select, disconnect, linked, startup, disconnected } =
    connectionController(
      context,
      host,
      folder,
      status,
      display,
      accountGuard(
        context.workspaceState,
        async (home) =>
          (folder?.root.scheme === "spook-config" &&
            folder.home === home &&
            workspace.textDocuments.some(
              (doc) =>
                doc.isDirty &&
                doc.uri.scheme === "spook-config" &&
                doc.uri.authority.toLowerCase() ===
                  folder.root.authority.toLowerCase() &&
                doc.uri.path.startsWith(folder.root.path + "/"),
            )) ||
          (await hasDrafts(home)),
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
                  home === studioHome ? "Studio Code Server" : home,
                  name,
                  legacy
                    ? t(
                        "These drafts were created before Spook recorded their account. Continue only if they belong to this account. Live checks can send draft content to Home Assistant.",
                      )
                    : t(
                        "This workspace will use the new account for this home.",
                      ),
                ].join("\n\n"),
              },
              choice,
            )) === choice
          );
        },
      ),
    );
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

  function details(remote: Remote) {
    const { client, home } = remote;
    return [
      home === studioHome ? "Studio Code Server" : home,
      `Home Assistant ${client.homeassistant} · Spook ${client.result.version} · Extension ${version} · Protocol ${client.result.protocol}`,
    ].join("\n");
  }

  let openedDocuments = false;
  let firstConnection = true;
  function display(remote?: Remote) {
    updateDetails(remote);
    if (firstConnection && remote) {
      firstConnection = false;
      // Opening the configuration folder restarts the extension host.
      if (
        host.desktop &&
        !selecting &&
        folder?.root.scheme === "spook-config" &&
        folder.home === remote.home
      )
        void openHomeTab(remote, () => session.current, true);
    }
    void commands.executeCommand("setContext", "spook.reconnecting", false);
    void commands.executeCommand(
      "setContext",
      "spook.workspace",
      !!folder && remote?.home === folder.home,
    );
    void commands.executeCommand(
      "setContext",
      "spook.workspaceNameChanged",
      folder?.root.scheme === "spook-config" &&
        remote?.home === folder.home &&
        folder.root.authority !== workspaceLabel(remote.name),
    );
    void commands.executeCommand(
      "setContext",
      "spook.configurationWorkspace",
      folder?.root.scheme === "spook-config" && remote?.home === folder.home,
    );
    if (remote)
      void commands.executeCommand("setContext", "spook.panelAvailable", true);
    void commands.executeCommand(
      "setContext",
      "spook.canFindEntityRuns",
      !!remote?.client.result.capabilities.includes("entity.runs"),
    );
    void commands.executeCommand(
      "setContext",
      "spook.canFindHome",
      !!remote?.client.result.capabilities.includes("editor.find"),
    );
    void commands.executeCommand(
      "setContext",
      "spook.canCategorize",
      !!remote?.client.result.capabilities.includes("editor.change_category"),
    );
    void commands.executeCommand(
      "setContext",
      "spook.canEditCategory",
      !!remote?.client.result.capabilities.includes("editor.edit_category"),
    );
    void commands.executeCommand(
      "setContext",
      "spook.canChangeDashboardIcon",
      !!remote?.client.result.capabilities.includes("dashboard.icon"),
    );
    void commands.executeCommand(
      "setContext",
      "spook.canChangeIcon",
      !!remote?.client.result.capabilities.includes("editor.change_icon"),
    );
    void commands.executeCommand(
      "setContext",
      "spook.canLabel",
      !!remote?.client.result.capabilities.includes("editor.change_labels"),
    );
    terminal?.refresh(remote);
    mcp.update(remote);
    setupMcp(remote);
    updateLiveHome(remote);
    status.text = remote
      ? `$(remote) ${remote.name}`
      : "$(debug-disconnect) Spook: " + t("Disconnected");
    status.tooltip = remote ? details(remote) : t("Connect to Home Assistant");
    // VS Code already owns the remote indicator for the mounted folder.
    // Keep our standalone action for local projects and connection failures.
    if (folder?.root.scheme === "spook-config" && remote?.home === folder.home)
      status.hide();
    else status.show();
    const ready = commands.executeCommand(
      "setContext",
      "spook.connected",
      !!remote,
    );
    // Reveal Documents once. Reconnecting should preserve the active view.
    if (remote && remote.home !== folder?.home && !openedDocuments) {
      void Promise.resolve(ready)
        .then(async () => {
          if (openedDocuments || session.current !== remote) return;
          openedDocuments = true;
          await commands.executeCommand("spook.home.focus", {
            preserveFocus: true,
          });
        })
        .catch(() => {
          openedDocuments = false;
        });
    }
  }

  async function choose(kind?: DocumentKind) {
    const remote = session.current ?? (await select());
    if (!remote) return;
    const { items, missing } = await documentChoices(
      remote,
      kind,
      recent.list(remote.home),
      recent.pins(remote.home),
    );
    if (session.current !== remote) return;
    if (missing.length) {
      void window.showWarningMessage(
        t("Could not list {0} on {1}.", missing.join(", "), remote.name),
      );
      if (!items.length) return;
    }
    if (!items.length) {
      void window.showInformationMessage(
        t("No {0} found in {1}.", kind ? kind + "s" : "documents", remote.name),
      );
      return;
    }
    const title = kind ? kind[0].toUpperCase() + kind.slice(1) : "Document";
    // Newer hosts keep the prompt visible while filtering. Older hosts
    // ignore it, so keep the title and search placeholder self-contained.
    const options = {
      title: `${t("Open {0}", t(title))} · ${remote.name} (${homeHost(remote.home)})`,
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
    const remote = await select(requested).finally(() => {
      selecting = false;
    });
    if (!remote || !host.canRestoreWorkspace) return;
    try {
      const mounting = await enterHomeWorkspace(
        context,
        remote,
        () => session.current,
        host.canRestoreWorkspace,
        hasDrafts,
      );
      if (!mounting && host.desktop)
        await openHomeTab(remote, () => session.current, true);
    } catch {
      if (session.current === remote)
        void window.showWarningMessage(
          t(
            "Connected, but the home workspace could not open. Try Spook: Open Remote Configuration…",
          ),
        );
    }
  }

  async function menu() {
    if (!session.current) return connect();
    const remote = session.current;
    const command = await homeMenu(
      remote,
      folder?.root.scheme === "spook-config" && folder.home === remote.home,
      host.desktop,
    );
    if (command && session.current === remote)
      await commands.executeCommand(command);
  }

  context.subscriptions.push(
    status,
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
        session.current ? "spook.home.focus" : "spook.entities.focus",
      );
    }),
    ...Object.entries({
      showAutomationRuns: "automationRuns",
      showDiagnostics: "diagnostics",
      showOutline: "documentOutline",
      showActions: "actions",
    }).map(([command, view]) =>
      commands.registerCommand("spook." + command, () =>
        commands.executeCommand("spook." + view + ".focus"),
      ),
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
    commands.registerCommand("spook.openWorkspace", async () => {
      const remote = session.current ?? (await select());
      if (!remote || !host.desktop) return;
      if (
        remote.home === folder?.home &&
        folder.root.scheme === "spook-config" &&
        folder.root.authority === workspaceLabel(remote.name)
      ) {
        await commands.executeCommand("workbench.view.explorer");
        return;
      }
      await chooseHomeWorkspace(context, remote, () => session.current);
    }),
    commands.registerCommand("spook.connect", () => connect()),
    commands.registerCommand("spook.disconnect", () => disconnect()),
    commands.registerCommand("spook.checkCompatibility", async () => {
      const remote = await select();
      if (remote)
        void window.showInformationMessage(
          t("Compatible · {0}", details(remote).replaceAll("\n", " · ")),
        );
    }),
  );
  const { updateLiveHome, depart, hasDrafts, assistanceContext } =
    registerDocuments(
      context,
      editorAPI(() => session.current, choose),
      select,
      startup,
      linked,
      recent,
      host.registerHandoff,
      sidebarWelcome(context, disconnected, welcomePage(context, host, connect))
        .visible,
    );
  start();
  return { disconnect, depart };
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
    async signIn(home, name, signal, stage) {
      return access(home, await signIn(home, name, signal, stage));
    },
    savedHomes: async () => sessions.homes().map((home) => ({ home })),
    pick: () => pickWebHome(sessions),
    refresh: async (home, signal) =>
      access(home, await sessions.resume(home, signal)),
  });
  registerWebSignOut(context, sessions, disconnect, depart);
}
