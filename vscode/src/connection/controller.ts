import type { registerHandoff } from "../desktop/handoff/receiver.ts";
import { setup } from "./onboarding.ts";
import {
  commands,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type StatusBarItem,
} from "vscode";
import { SetupRequired, SetupHandled } from "../protocol/setup.ts";
import { offerSetup } from "./setup.ts";
import { connectionFailure, type ConnectionProbe } from "./diagnosis.ts";
import { Reconnect, resumable, connectLinkedHome } from "./reconnect.ts";
import {
  Session,
  connectHome,
  type Remote,
  type StudioConnection,
} from "./session.ts";
import { homeURL, studioHome, type Home } from "./home.ts";
import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";

export type ConnectionHost = {
  desktop: boolean;
  registerHandoff?: typeof registerHandoff;
  signIn(
    address: string,
    name?: string,
    signal?: AbortSignal,
  ): PromiseLike<string | undefined>;
  pick(): Promise<Home | undefined>;
  refresh(home: string, signal: AbortSignal): Promise<string | undefined>;
  studio?: StudioConnection;
  probe?: ConnectionProbe;
};

export function connectionController(
  context: ExtensionContext,
  host: ConnectionHost,
  folder: HomeWorkspace | undefined,
  status: StatusBarItem,
  display: (remote?: Remote) => void,
) {
  const { desktop, signIn, pick, refresh, studio } = host;
  const version: string = context.extension.packageJSON.version;
  const reconnect = new Reconnect();
  const session = new Session(
    (remote) => {
      if (!disposed) display(remote);
    },
    (home) => {
      if (!disposed && !pending) void resume(home, false);
    },
  );
  const workspaceKey = "spook.connectedHome";
  // Trust can be granted after activation, before the first connection.
  const canRemember = () =>
    desktop && workspace.isTrusted && !!workspace.workspaceFolders?.length;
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
  let awaitingTrust = desktop && !workspace.isTrusted;
  let disposed = false;
  let restoring: Promise<Remote | undefined> | undefined;
  let interactive: AbortController | undefined;
  let selectedHome: string | undefined;
  let pending: Promise<Remote | undefined> | undefined;
  function rememberHome(home?: string) {
    // A connection or disconnect in this window supersedes saved startup state.
    awaitingTrust = false;
    target = home;
    void commands.executeCommand("setContext", "spook.canReconnect", !!home);
    if (canRemember())
      void context.workspaceState.update(workspaceKey, resumable(target) ?? "");
  }

  async function contract() {
    const bytes = await workspace.fs.readFile(
      Uri.joinPath(context.extensionUri, "dist/contract.json"),
    );
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function resume(home: string, startup: boolean) {
    if (!resumable(home) || home !== target || typeof WebSocket === "undefined")
      return;
    void commands.executeCommand("setContext", "spook.reconnecting", true);
    status.text = "$(sync~spin) Spook: Reconnecting";
    status.tooltip = home === studioHome ? "Studio Code Server" : home;
    status.show();
    const restore = reconnect
      .run(startup, async (signal) => {
        if (desktop && !workspace.isTrusted) return;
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
    let probe: ConnectionProbe | undefined;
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
      const token = app ? undefined : await signIn(home, selected.name, signal);
      if ((!app && !token) || signal.aborted) return;
      const agreement = await contract();
      if (token) probe = host.probe;
      const onboard = token ? setup(home, token, version, signal) : undefined;
      while (!signal.aborted) {
        try {
          const remote = await session.switchTo(
            (closed) =>
              app
                ? studio!(version, agreement, closed)
                : connectHome(
                    home,
                    token!,
                    version,
                    agreement,
                    closed,
                    onboard,
                  ),
            signal,
          );
          if (!signal.aborted) rememberHome(home);
          return remote;
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof SetupHandled) {
            if (error.retry) continue;
            return;
          }
          if (!(error instanceof SetupRequired)) throw error;
          if (!(await offerSetup(home, error.issue))) return;
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      const message = await connectionFailure(
        error,
        selectedHome,
        probe,
        signal,
      );
      if (!signal.aborted) void window.showErrorMessage(message);
      return;
    }
  }

  function select(requested?: Home) {
    if (disposed || (pending && requested && requested.home !== selectedHome))
      return Promise.resolve(undefined);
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

  async function reconnectHome() {
    if (pending || disposed) return;
    const home = session.current?.home ?? target;
    if (home) await select({ home });
    else
      void window.showInformationMessage(
        "Connect to a home before reconnecting.",
      );
  }

  const linked = async (home: string) => {
    if (disposed || !workspace.isTrusted) return;
    return connectLinkedHome(home, {
      pinned: folder?.home,
      desktop,
      current: session.current,
      pending,
      selectedHome,
      select,
    });
  };

  context.subscriptions.push(
    {
      dispose() {
        disposed = true;
        reconnect.cancel();
        interactive?.abort();
        session.current?.client.close();
      },
    },
    commands.registerCommand("spook.reconnect", reconnectHome),
  );

  function start() {
    void commands.executeCommand("setContext", "spook.canReconnect", !!target);
    if (awaitingTrust)
      context.subscriptions.push(
        workspace.onDidGrantWorkspaceTrust(() => {
          if (
            !awaitingTrust ||
            disposed ||
            session.current ||
            pending ||
            restoring
          )
            return;
          awaitingTrust = false;
          const home = startupHome();
          if (!home) return;
          target = home;
          void commands.executeCommand(
            "setContext",
            "spook.canReconnect",
            true,
          );
          void resume(home, true);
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
  }

  return {
    session,
    start,
    select,
    disconnect,
    linked,
    startup: async () => restoring ?? pending,
  };
}
