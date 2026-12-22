import { t } from "../i18n.ts";
import type { RegisterHandoff } from "./handoff.ts";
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
  type SessionWatch,
} from "./session.ts";
import { homeURL, studioHome, type Home } from "./home.ts";
import { recognizeConfiguration } from "../editor/configuration/link-offer.ts";
import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";

export type PendingLogin = {
  accept(): Promise<void | SessionWatch>;
  discard(): void;
  // An access token lasts half an hour. Repairing Spook can take longer.
  renew?(signal: AbortSignal): Promise<string | undefined>;
};

type Access = string | { token: string; watch: SessionWatch };

export type SavedSignOut = (active: () => boolean) => Promise<void>;

export type ConnectionHost = {
  desktop: boolean;
  savedSignOut?(remote: Remote): SavedSignOut | undefined;
  mcpProxy?: typeof import("../desktop/mcp-proxy.ts").desktopMcp;
  registerTerminal?: typeof import("../desktop/terminal/profile.ts").registerTerminal;
  canRestoreWorkspace?(home: string): Promise<boolean>;
  socket?: (url: string) => WebSocket;
  registerHandoff?: RegisterHandoff;
  signIn(
    address: string,
    name?: string,
    signal?: AbortSignal,
    stage?: (session: PendingLogin) => void,
  ): PromiseLike<Access | undefined>;
  pick(): Promise<Home | undefined>;
  savedHomes?(): Promise<Home[]>;
  discoverHomes?(found: (home: Home) => void, finished: () => void): () => void;
  refresh(home: string, signal: AbortSignal): Promise<Access | undefined>;
  studio?: StudioConnection;
  probe?: ConnectionProbe;
};

export function connectionController(
  context: ExtensionContext,
  host: ConnectionHost,
  folder: HomeWorkspace | undefined,
  status: StatusBarItem,
  display: (remote?: Remote) => void,
  guard?: ConstructorParameters<typeof Session>[2],
) {
  const { desktop, signIn, pick, refresh, studio } = host;
  const version: string = context.extension.packageJSON.version;
  const reconnect = new Reconnect();
  const session = new Session(
    (remote) => {
      if (unsaved && unsaved.remote !== remote) {
        unsaved.login.discard();
        unsaved = undefined;
      }
      if (disposed) return;
      // Publish the reconnect target before the old debugger finishes detaching.
      if (remote && interactive && !interactive.signal.aborted)
        rememberHome(remote.home);
      display(remote);
    },
    (home) => {
      if (disposed) return;
      if (pending) deferredDrop = home;
      else void resume(home, false);
    },
    guard,
  );
  const workspaceKey = "spook.connectedHome";
  // Trust can be granted after activation, before the first connection.
  const canRemember = () =>
    desktop && workspace.isTrusted && !!workspace.workspaceFolders?.length;
  let target: string | undefined;
  let discovering: Promise<Remote | undefined> | undefined;
  let awaitingTrust = desktop && !workspace.isTrusted;
  let disposed = false;
  let restoring: Promise<Remote | undefined> | undefined;
  let interactive: AbortController | undefined;
  let selectedHome: string | undefined;
  let pending: Promise<Remote | undefined> | undefined;
  let deferredDrop: string | undefined;
  // Home Assistant closes the connection of a revoked login. Keep one that
  // could not be saved until its connection ends.
  let unsaved: { remote: Remote; login: PendingLogin } | undefined;
  function rememberHome(home?: string) {
    // A connection or disconnect in this window supersedes saved startup state.
    awaitingTrust = false;
    discovering = undefined;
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
    if (
      !resumable(home) ||
      home !== target ||
      (!host.socket && typeof WebSocket === "undefined")
    )
      return;
    void commands.executeCommand("setContext", "spook.reconnecting", true);
    status.text = "$(sync~spin) " + t("Spook: Reconnecting");
    status.tooltip = home === studioHome ? "Studio Code Server" : home;
    status.show();
    async function report(error: Error, signal: AbortSignal) {
      const current = () =>
        !signal.aborted && !disposed && target === home && !session.current;
      if (error instanceof SetupRequired) {
        if (error.issue === "unconfigured" && (!startup || home !== studioHome))
          return;
        if (current())
          void offerSetup(home, error.issue, current)
            .then((retry) => {
              if (retry && current()) void select({ home });
            })
            .catch(() => {
              if (current())
                void window.showErrorMessage(
                  t(
                    "Could not open Spook settings. Check the Home Assistant browser address.",
                  ),
                );
            });
        return;
      }
      const message = await connectionFailure(error, home);
      if (!current()) return;
      // Do not block startup or draft recovery on a notification.
      const action =
        home !== studioHome && "code" in error && error.code === "auth_invalid"
          ? t("Sign In")
          : t("Reconnect");
      void window.showWarningMessage(message, action).then((choice) => {
        if (choice && current()) void select({ home });
      });
    }
    const restore = reconnect
      .run(
        startup,
        async (signal) => {
          if (desktop && !workspace.isTrusted) return;
          if (home === studioHome) {
            if (!studio || !workspace.isTrusted) return;
            const agreement = await contract();
            if (signal.aborted) return;
            return session.switchTo(
              (closed) => studio(version, agreement, closed, signal),
              signal,
            );
          }
          const access = await refresh(home, signal);
          const token = typeof access === "string" ? access : access?.token;
          if (!token || signal.aborted) return;
          const agreement = await contract();
          if (signal.aborted) return;
          return session.switchTo(
            (closed) =>
              connectHome(
                home,
                token,
                version,
                agreement,
                closed,
                undefined,
                host.socket,
                signal,
              ),
            signal,
            typeof access === "object" ? access.watch : undefined,
          );
        },
        report,
      )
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
    if (home && interactive && selectedHome !== home) {
      // Signing out can finish while another home is being chosen or connected.
      rememberHome();
      return session.disconnect(home, true);
    }
    interactive?.abort();
    rememberHome();
    return session.disconnect();
  }

  async function connect(signal: AbortSignal, requested?: Home) {
    let probe: ConnectionProbe | undefined;
    let login: PendingLogin | undefined;
    try {
      const selected =
        requested ??
        (folder && !session.current ? { home: folder.home } : await pick());
      if (!selected || signal.aborted) return;
      const home = homeURL(selected.home);
      selectedHome = home;
      if (!host.socket && typeof WebSocket === "undefined") {
        void window.showErrorMessage(
          t("Update VS Code to an extension host with WebSocket support."),
        );
        return;
      }
      const app = home === studioHome;
      if (app && (!studio || !workspace.isTrusted)) {
        void window.showErrorMessage(
          t("Open this home in a trusted Studio Code Server workspace."),
        );
        return;
      }
      const access = app
        ? undefined
        : await signIn(home, selected.name, signal, (session) => {
            login = session;
          });
      let token = typeof access === "string" ? access : access?.token;
      if ((!app && !token) || signal.aborted) return;
      const agreement = await contract();
      if (token) probe = host.probe;
      const onboard = token
        ? setup(home, () => token, version, signal)
        : undefined;
      async function renewToken() {
        if (app) return;
        const renewed = login
          ? await login.renew?.(signal)
          : await refresh(home, signal);
        token =
          (typeof renewed === "string" ? renewed : renewed?.token) ?? token;
      }
      while (!signal.aborted) {
        try {
          const remote = await session.switchTo(
            (closed) =>
              app
                ? studio!(version, agreement, closed, signal)
                : connectHome(
                    home,
                    token!,
                    version,
                    agreement,
                    closed,
                    onboard,
                    host.socket,
                    signal,
                  ),
            signal,
            typeof access === "object" ? access.watch : undefined,
          );
          if (!signal.aborted && session.current === remote) {
            if (login) {
              try {
                const watch = await login.accept();
                login = undefined;
                if (watch) await session.watchSaved(remote, watch);
              } catch {
                if (session.current !== remote) return;
                if (!login) {
                  remote.client.close();
                  void window.showWarningMessage(
                    t(
                      "Disconnected because the saved Home Assistant sign-in could not be verified.",
                    ),
                  );
                  return;
                }
                void window.showWarningMessage(
                  t("Connected, but this sign-in could not be remembered."),
                );
                unsaved = { remote, login };
                login = undefined;
              }
            }
          }
          return session.current === remote ? remote : undefined;
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof SetupHandled) {
            if (!error.retry) return;
            await renewToken();
            continue;
          }
          if (!(error instanceof SetupRequired)) throw error;
          if (!(await offerSetup(home, error.issue, () => !signal.aborted)))
            return;
          await renewToken();
        }
      }
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof Error &&
          "code" in error &&
          error.code === "account_cancelled")
      )
        return;
      const message = await connectionFailure(
        error,
        selectedHome,
        probe,
        signal,
      );
      if (!signal.aborted) void window.showErrorMessage(message);
      return;
    } finally {
      login?.discard();
    }
  }

  function select(requested?: Home) {
    if (disposed || (pending && requested && requested.home !== selectedHome))
      return Promise.resolve(undefined);
    if (pending) return pending;
    const interrupted = restoring && target;
    reconnect.cancel();
    discovering = undefined;
    interactive = new AbortController();
    pending = connect(interactive.signal, requested).finally(() => {
      selectedHome = undefined;
      interactive = undefined;
      pending = undefined;
      // The old socket can drop while the picker or sign-in is open, or have
      // been reconnecting already. Only retry if the selection left that home
      // active but offline.
      const dropped = deferredDrop ?? interrupted;
      deferredDrop = undefined;
      if (dropped && !disposed && !session.current && target === dropped)
        void resume(dropped, false);
    });
    return pending;
  }

  async function reconnectHome() {
    if (pending || disposed) return;
    const home = session.current?.home ?? target;
    if (home) await select({ home });
    else
      void window.showInformationMessage(
        t("Connect to a home before reconnecting."),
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
        void session.disconnect();
      },
    },
    commands.registerCommand("spook.reconnect", reconnectHome),
  );

  function restoreStartup(afterTrust = false) {
    if (!canRemember()) return;
    const saved = context.workspaceState.get<string>(workspaceKey);
    const home = resumable(saved ?? folder?.home);
    if (home && (!folder || folder.home === home)) {
      target = home;
      void commands.executeCommand("setContext", "spook.canReconnect", true);
      void resume(home, true);
    } else if (saved === undefined && folder) {
      // A LAN home needs explicit HTTP consent in this window.
      if (!afterTrust) void select();
    } else if (saved === undefined && studio) {
      // A manual selection or disconnect supersedes the asynchronous check.
      discovering = hasConfiguration().then((found) => {
        if (!discovering) return;
        discovering = undefined;
        if (!found || disposed || !canRemember()) return;
        target = studioHome;
        void commands.executeCommand("setContext", "spook.canReconnect", true);
        return resume(studioHome, true);
      });
    }
  }

  async function hasConfiguration() {
    for (const root of workspace.workspaceFolders ?? []) {
      const { scheme } = root.uri;
      if (scheme !== "file" && scheme !== "vscode-remote") continue;
      if (await recognizeConfiguration(root)) return true;
      if (!discovering || disposed) break;
    }
    return false;
  }

  function start() {
    void commands.executeCommand("setContext", "spook.canReconnect", false);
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
          restoreStartup(true);
        }),
      );
    else restoreStartup();
  }

  return {
    session,
    start,
    select,
    disconnect,
    linked,
    disconnected: () =>
      !disposed && !session.current && !restoring && !pending && !discovering,
    startup: async () => restoring ?? pending ?? discovering,
  };
}
