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
import { Session, connectHome, type Remote } from "./connection/session.ts";
import { homeURL, type Home } from "./connection/home.ts";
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
) {
  const reconnect = new Reconnect();
  const session = new Session(display, (home) => {
    if (!pending) void resume(home, false);
  });
  const folder = workspaceHome(context);
  const workspaceKey = "spook.connectedHome";
  // Trust can be granted after activation, before the first connection.
  const canRemember = () =>
    !!refresh && workspace.isTrusted && !!workspace.workspaceFolders?.length;
  let target = canRemember()
    ? resumable(
        context.workspaceState.get<string>(workspaceKey, folder?.home ?? ""),
      )
    : undefined;
  if (folder && folder.home !== target) target = undefined;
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
      home,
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
    status.tooltip = home;
    status.show();
    const restore = reconnect
      .run(startup, async (signal) => {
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
      const token = await signIn(home, selected.name);
      if (!token || signal.aborted) return;
      const agreement = await contract();
      while (!signal.aborted) {
        try {
          const remote = await session.switchTo(
            (closed) => connectHome(home, token, version, agreement, closed),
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
    const { items, missing } = await documentChoices(remote, kind);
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
      title: `Open ${title} · ${remote.name} (${new URL(remote.home).host})`,
      placeHolder: !kind
        ? "Search by name, category, type, entity ID or dashboard path"
        : kind === "dashboard"
          ? "Search by title or URL path"
          : kind === "automation"
            ? "Search by name, category or entity ID"
            : "Search by name or entity ID",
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
    const action = await window.showQuickPick(
      [
        ...(folder?.home === remote.home
          ? []
          : [
              {
                label: "$(list-tree) Show Home in Explorer",
                command: "spook.showExplorer",
              },
              ...(refresh &&
              remote.client.result.capabilities.includes("editor.files")
                ? [
                    {
                      label: "$(root-folder-opened) Open Home as Workspace…",
                      command: "spook.openWorkspace",
                    },
                  ]
                : []),
            ]),
        { label: "$(search) Find Entity…", command: "spook.findEntity" },
        {
          label: "$(list-tree) Browse Entities",
          command: "spook.showEntities",
        },
        { label: "$(go-to-file) Open…", command: "spook.openDocument" },
        {
          label: "$(file-code) Open Automation…",
          command: "spook.openAutomation",
        },
        { label: "$(file-code) Open Script…", command: "spook.openScript" },
        {
          label: "$(dashboard) Open Dashboard…",
          command: "spook.openDashboard",
        },
        { label: "$(arrow-swap) Switch Home…", command: "spook.connect" },
        { label: "$(info) Connection Details", command: "spook.details" },
        {
          label: "$(debug-disconnect) Disconnect",
          command: "spook.disconnect",
        },
      ],
      { title: `${remote.name} · ${remote.home}` },
    );
    if (action && session.current === remote)
      await commands.executeCommand(action.command);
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
          detail: `This window will switch to the managed YAML files on ${remote.home}. Your project stays on disk.`,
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
  register(context, (address) =>
    window.showInputBox({
      title: "Sign in to " + new URL(address).host,
      prompt: "Enter a long-lived access token for this connection only.",
      password: true,
    }),
  );
}
