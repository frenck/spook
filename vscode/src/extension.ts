import { registerWebSignIn } from "./web/sign-in.ts";
import { homeMenu } from "./connection/menu.ts";
import { recentDocuments } from "./editor/workspace/recent.ts";
import { registerMcp } from "./connection/mcp/provider.ts";
import { openHome } from "./connection/browser.ts";
import { SetupRequired } from "./protocol/setup.ts";
import { offerSetup } from "./connection/setup.ts";
import {
  commands,
  StatusBarAlignment,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import {
  Reconnect,
  resumable,
  connectLinkedHome,
} from "./connection/reconnect.ts";
import {
  Session,
  connectHome,
  type Remote,
  type StudioConnection,
} from "./connection/session.ts";
import { homeHost, homeURL, studioHome, type Home } from "./connection/home.ts";
import { manualAddress } from "./connection/address.ts";
import { documentChoices } from "./editor/workspace/document-picker.ts";
import { newCommand } from "./editor/drafts/create-editor.ts";
import {
  workspaceHome,
  openHomeWorkspace,
} from "./editor/workspace/home-workspace.ts";
import { registerDocuments } from "./editor/documents.ts";
import type { DocumentKind } from "./editor/drafts/draft.ts";
import { editorAPI } from "./editor/drafts/api.ts";

type SignIn = (
  address: string,
  name?: string,
) => PromiseLike<string | undefined>;
type PickHome = () => Promise<Home | undefined>;

export function register(
  context: ExtensionContext,
  signIn: SignIn,
  pick: PickHome = async () => {
    const home = await manualAddress();
    return home ? { home } : undefined;
  },
  refresh?: (home: string, signal: AbortSignal) => Promise<string | undefined>,
  studio?: StudioConnection,
) {
  const reconnect = new Reconnect();
  const session = new Session(display, (home) => {
    if (!pending) void resume(home, false);
  });
  const updateMcp = registerMcp(context, () => session.current);
  const folder = workspaceHome(context);
  const workspaceKey = "spook.connectedHome";
  // Trust can be granted after activation, before the first connection.
  const canRemember = () =>
    !!refresh && workspace.isTrusted && !!workspace.workspaceFolders?.length;
  function startupHome() {
    if (!canRemember()) return;
    const fallback = folder?.home ?? (studio ? studioHome : "");
    const saved = resumable(
      context.workspaceState.get<string>(workspaceKey, fallback),
    );
    if (folder && folder.home !== saved) return;
    return saved;
  }
  let target = startupHome();
  const recent = recentDocuments(context);
  let disposed = false;
  let restoring: Promise<Remote | undefined> | undefined;
  let interactive: AbortController | undefined;
  let selectedHome: string | undefined;
  let pending: Promise<Remote | undefined> | undefined;
  const status = window.createStatusBarItem(
    "spook.connection",
    StatusBarAlignment.Left,
    90,
  );
  status.name = "Spook connection";
  status.command = "spook.connection";
  const version: string = context.extension.packageJSON.version;

  function details(remote: Remote) {
    const { client, home } = remote;
    return [
      home === studioHome ? "Studio Code Server" : home,
      `Home Assistant ${client.homeassistant} · Spook ${client.result.version} · Extension ${version} · Protocol ${client.result.protocol}`,
    ].join("\n");
  }

  function display(remote?: Remote) {
    if (disposed) return;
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
      "spook.canCategorize",
      !!remote?.client.result.capabilities.includes("editor.change_category"),
    );
    updateMcp(remote);
    updateLiveHome(remote);
    status.text = remote
      ? `$(remote) ${remote.name}`
      : "$(debug-disconnect) Spook: Disconnected";
    status.tooltip = remote ? details(remote) : "Connect to Home Assistant";
    status.show();
    void commands.executeCommand("setContext", "spook.connected", !!remote);
  }

  function rememberHome(home?: string) {
    target = resumable(home);
    if (canRemember())
      void context.workspaceState.update(workspaceKey, target ?? "");
  }

  async function contract() {
    const bytes = await workspace.fs.readFile(
      Uri.joinPath(context.extensionUri, "dist/contract.json"),
    );
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function resume(home: string, startup: boolean) {
    if (!refresh || home !== target || typeof WebSocket === "undefined") return;
    void commands.executeCommand("setContext", "spook.reconnecting", true);
    status.text = "$(sync~spin) Spook: Reconnecting";
    status.tooltip = home === studioHome ? "Studio Code Server" : home;
    status.show();
    const restore = reconnect
      .run(startup, async (signal) => {
        if (home === studioHome) {
          if (!studio || !workspace.isTrusted) return;
          const agreement = await contract();
          if (signal.aborted) return;
          return session.switchTo(
            (closed) => studio(version, agreement, closed),
            signal,
          );
        }
        const token = await refresh(home, signal);
        if (!token || signal.aborted) return;
        const agreement = await contract();
        if (signal.aborted) return;
        return session.switchTo(
          (closed) => connectHome(home, token, version, agreement, closed),
          signal,
        );
      })
      .finally(() => {
        if (restoring !== restore) return;
        restoring = undefined;
        if (!session.current && !disposed) display();
      });
    restoring = restore;
    return restore;
  }

  function disconnect(home?: string) {
    if (home && home !== target && session.current?.home !== home) {
      if (home === selectedHome) interactive?.abort();
      return;
    }
    reconnect.cancel();
    interactive?.abort();
    rememberHome();
    session.disconnect();
  }

  async function connect(signal: AbortSignal, requested?: Home) {
    try {
      const selected =
        requested ??
        (folder && !session.current ? { home: folder.home } : await pick());
      if (!selected || signal.aborted) return;
      const home = homeURL(selected.home);
      selectedHome = home;
      if (typeof WebSocket === "undefined") {
        void window.showErrorMessage(
          "Update VS Code to an extension host with WebSocket support.",
        );
        return;
      }
      const app = home === studioHome;
      if (app && (!studio || !workspace.isTrusted)) {
        void window.showErrorMessage(
          "Open this home in a trusted Studio Code Server workspace.",
        );
        return;
      }
      const token = app ? undefined : await signIn(home, selected.name);
      if ((!app && !token) || signal.aborted) return;
      const agreement = await contract();
      while (!signal.aborted) {
        try {
          const remote = await session.switchTo(
            (closed) =>
              app
                ? studio!(version, agreement, closed)
                : connectHome(home, token!, version, agreement, closed),
            signal,
          );
          if (!signal.aborted) rememberHome(home);
          return remote;
        } catch (error) {
          if (!(error instanceof SetupRequired)) throw error;
          if (!(await offerSetup(home, error.issue))) return;
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      const message =
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string"
          ? error.message
          : "Could not connect. Check the Home Assistant address and network.";
      void window.showErrorMessage(message);
      return;
    }
  }

  function select(requested?: Home) {
    if (pending) return pending;
    reconnect.cancel();
    interactive = new AbortController();
    pending = connect(interactive.signal, requested).finally(() => {
      selectedHome = undefined;
      interactive = undefined;
      pending = undefined;
    });
    return pending;
  }

  async function choose(kind?: DocumentKind) {
    const remote = session.current ?? (await select());
    if (!remote) return;
    const { items, missing } = await documentChoices(
      remote,
      kind,
      recent.list(remote.home),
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
    const selected = await window.showQuickPick(items, {
      title: `Open ${title} · ${remote.name} (${homeHost(remote.home)})`,
      placeHolder: !kind
        ? "Search by name, category, type, entity ID or dashboard path"
        : kind === "dashboard"
          ? "Search by title or URL path"
          : "Search by name, category or entity ID",
      matchOnDescription: true,
    });
    if (!selected || session.current !== remote) return;
    const { documentKind, id } = selected;
    if (!id) {
      await commands.executeCommand(newCommand(documentKind));
      return;
    }
    return { home: remote.home, ref: { kind: documentKind, id } };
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
      !!refresh,
    );
    if (command && session.current === remote)
      await commands.executeCommand(command);
  }

  context.subscriptions.push(
    status,
    {
      dispose: () => {
        disposed = true;
        reconnect.cancel();
        interactive?.abort();
        session.current?.client.close();
      },
    },
    commands.registerCommand("spook.connection", menu),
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
      if (!remote || !refresh) return;
      if (remote.home === folder?.home) {
        await commands.executeCommand("workbench.view.explorer");
        return;
      }
      const choice = await window.showInformationMessage(
        `Open ${remote.name} as a workspace?`,
        {
          modal: true,
          detail: `This window will switch to the managed YAML files on ${remote.home === studioHome ? "Studio Code Server" : remote.home}. Your project stays on disk.`,
        },
        "Open Workspace",
      );
      if (choice === "Open Workspace" && remote === session.current)
        await openHomeWorkspace(context, remote);
    }),
    commands.registerCommand("spook.connect", async () => {
      await select();
    }),
    commands.registerCommand("spook.disconnect", () => disconnect()),
    commands.registerCommand("spook.details", () => {
      if (session.current)
        void window.showInformationMessage(session.current.name, {
          modal: true,
          detail: details(session.current),
        });
    }),
    commands.registerCommand("spook.checkCompatibility", async () => {
      const remote = await select();
      if (remote)
        void window.showInformationMessage(
          `Compatible · ${details(remote).replace("\n", " · ")}`,
        );
    }),
  );
  const updateLiveHome = registerDocuments(
    context,
    editorAPI(() => session.current, choose),
    select,
    async () => restoring ?? pending,
    async (home: string) => {
      if (disposed || !workspace.isTrusted) return;
      return connectLinkedHome(home, {
        pinned: folder?.home,
        desktop: !!refresh,
        current: session.current,
        pending,
        selectedHome,
        select,
      });
    },
    recent,
  );
  if (studio)
    context.subscriptions.push(
      workspace.onDidGrantWorkspaceTrust(() => {
        if (
          !session.current &&
          !pending &&
          !restoring &&
          startupHome() === studioHome
        ) {
          target = studioHome;
          void resume(target, true);
        }
      }),
    );
  if (target) resume(target, true);
  else if (
    folder &&
    !resumable(folder.home) &&
    canRemember() &&
    context.workspaceState.get(workspaceKey) === undefined
  ) {
    // A LAN home needs explicit HTTP consent in this window.
    void select();
  }
  return disconnect;
}

export function activate(context: ExtensionContext) {
  register(context, registerWebSignIn(context));
}
