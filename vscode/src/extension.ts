import { accountGuard } from "./connection/account.ts";
import { registerWebHandoff } from "./web/handoff.ts";
import { registerWebSignIn } from "./web/sign-in.ts";
import { homeMenu } from "./connection/menu.ts";
import { recentDocuments } from "./editor/workspace/recent.ts";
import { showMcpStatus } from "./connection/mcp/status.ts";
import { registerMcp } from "./connection/mcp/provider.ts";
import { openHome } from "./connection/browser.ts";
import { registerConnectionDetails } from "./connection/details/commands.ts";
import {
  connectionController,
  type ConnectionHost,
} from "./connection/controller.ts";
import { pickWebHome, registerWebSignOut } from "./web/homes.ts";
import {
  commands,
  StatusBarAlignment,
  window,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "./connection/session.ts";
import { homeHost, studioHome } from "./connection/home.ts";
import { documentChoices } from "./editor/workspace/document-picker.ts";
import { newCommand } from "./editor/drafts/create-editor.ts";
import {
  workspaceHome,
  chooseHomeWorkspace,
} from "./editor/workspace/home-workspace.ts";
import { registerDocuments } from "./editor/documents.ts";
import type { DocumentKind } from "./editor/drafts/draft.ts";
import { editorAPI } from "./editor/drafts/api.ts";

export function register(context: ExtensionContext, host: ConnectionHost) {
  const folder = workspaceHome(context);
  const recent = recentDocuments(context);
  const status = window.createStatusBarItem(
    "spook.connection",
    StatusBarAlignment.Left,
    90,
  );
  status.name = "Spook connection";
  status.command = "spook.connection";
  const version: string = context.extension.packageJSON.version;

  const { session, start, select, disconnect, linked, startup } =
    connectionController(
      context,
      host,
      folder,
      status,
      display,
      accountGuard(
        context.workspaceState,
        (home) => hasDrafts(home),
        (home): boolean => session.current?.home === home,
        async (home, name, legacy) => {
          const choice = legacy ? "Use This Account" : "Switch Account";
          return (
            (await window.showWarningMessage(
              legacy
                ? "Use this account with existing local drafts?"
                : "Switch the Home Assistant account for this workspace?",
              {
                modal: true,
                detail: [
                  home === studioHome ? "Studio Code Server" : home,
                  name,
                  legacy
                    ? "These drafts were created before Spook recorded their account. Continue only if they belong to this account. Live checks can send draft content to Home Assistant."
                    : "This workspace will use the new account for this home.",
                ].join("\n\n"),
              },
              choice,
            )) === choice
          );
        },
      ),
    );
  const mcp = registerMcp(context, () => session.current);
  registerConnectionDetails(context, () => session.current, host.desktop);

  function details(remote: Remote) {
    const { client, home } = remote;
    return [
      home === studioHome ? "Studio Code Server" : home,
      `Home Assistant ${client.homeassistant} · Spook ${client.result.version} · Extension ${version} · Protocol ${client.result.protocol}`,
    ].join("\n");
  }

  function display(remote?: Remote) {
    void commands.executeCommand("setContext", "spook.reconnecting", false);
    void commands.executeCommand(
      "setContext",
      "spook.workspace",
      !!folder && remote?.home === folder.home,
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
    mcp.update(remote);
    updateLiveHome(remote);
    status.text = remote
      ? `$(remote) ${remote.name}`
      : "$(debug-disconnect) Spook: Disconnected";
    status.tooltip = remote ? details(remote) : "Connect to Home Assistant";
    status.show();
    void commands.executeCommand("setContext", "spook.connected", !!remote);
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
        `Could not list ${missing.join(", ")} on ${remote.name}.`,
      );
      if (!items.length) return;
    }
    if (!items.length) {
      void window.showInformationMessage(
        `No ${kind ? kind + "s" : "documents"} found in ${remote.name}.`,
      );
      return;
    }
    const title = kind ? kind[0].toUpperCase() + kind.slice(1) : "Document";
    // Newer hosts keep the prompt visible while filtering. Older hosts
    // ignore it, so keep the title and search placeholder self-contained.
    const options = {
      title: `Open ${title} · ${remote.name} (${homeHost(remote.home)})`,
      prompt:
        "Managed drafts stay local until you choose Save to Home Assistant (Ctrl+S or ⌘S). Linked YAML saves to the workspace.",
      placeHolder: !kind
        ? "Search by name, label, category, type, entity ID or dashboard path"
        : kind === "dashboard"
          ? "Search by title or URL path"
          : "Search by name, label, category or entity ID",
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

  async function menu() {
    if (!session.current) {
      await select();
      return;
    }
    const remote = session.current;
    const command = await homeMenu(
      remote,
      folder?.home === remote.home,
      host.desktop,
    );
    if (command && session.current === remote)
      await commands.executeCommand(command);
  }

  context.subscriptions.push(
    status,
    commands.registerCommand("spook.connection", menu),
    commands.registerCommand("spook.mcpStatus", async () => {
      const remote = session.current;
      if (remote)
        await showMcpStatus(remote, await mcp.status(), () => session.current);
    }),
    commands.registerCommand("spook.showPanel", async () => {
      await commands.executeCommand("setContext", "spook.panelAvailable", true);
      await commands.executeCommand("spook.entities.focus");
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
    commands.registerCommand("spook.openHome", async () => {
      if (!session.current) return;
      try {
        await openHome(session.current.home);
      } catch {
        void window.showErrorMessage(
          "Check the Home Assistant browser address.",
        );
      }
    }),
    commands.registerCommand("spook.openWorkspace", async () => {
      const remote = session.current ?? (await select());
      if (!remote || !host.desktop) return;
      if (remote.home === folder?.home) {
        await commands.executeCommand("workbench.view.explorer");
        return;
      }
      await chooseHomeWorkspace(context, remote, () => session.current);
    }),
    commands.registerCommand("spook.connect", async () => {
      await select();
    }),
    commands.registerCommand("spook.disconnect", () => disconnect()),
    commands.registerCommand("spook.checkCompatibility", async () => {
      const remote = await select();
      if (remote)
        void window.showInformationMessage(
          `Compatible · ${details(remote).replace("\n", " · ")}`,
        );
    }),
  );
  const { updateLiveHome, depart, hasDrafts } = registerDocuments(
    context,
    editorAPI(() => session.current, choose),
    select,
    startup,
    linked,
    recent,
    host.registerHandoff,
  );
  start();
  return { disconnect, depart };
}

export function activate(context: ExtensionContext) {
  const { signIn, sessions } = registerWebSignIn(context);
  const { disconnect, depart } = register(context, {
    desktop: false,
    registerHandoff: registerWebHandoff,
    signIn,
    pick: () => pickWebHome(sessions),
    refresh: (home, signal) => sessions.resume(home, signal),
  });
  registerWebSignOut(context, sessions, disconnect, depart);
}
