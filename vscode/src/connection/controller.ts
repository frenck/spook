import { t } from "../i18n.ts";
import { note, timed } from "../log.ts";
import type { RegisterHandoff } from "./handoff.ts";
import { setup } from "./onboarding.ts";
import {
  commands,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import {
  flowRequests,
  type FlowRequest,
} from "../protocol/onboarding/config-flow.ts";
import {
  SetupRequired,
  SetupHandled,
  type SetupHandler,
} from "../protocol/setup.ts";
import type { Contract } from "../protocol/compatibility.ts";
import { offerSetup } from "./setup.ts";
import { connectingNotice, type ConnectingNotice } from "./connecting.ts";
import {
  connectionFailure,
  lookForHome,
  noAnswer,
  worthAnotherTry,
  type ConnectionProbe,
} from "./diagnosis.ts";
import {
  endsSignIn,
  mayBeAnotherHome,
  saysGoodbye,
  type Away,
} from "./away.ts";
import {
  allowPlainHTTP,
  connectLinkedHome,
  plainHome,
  Reconnect,
  resumable,
} from "./reconnect.ts";
import {
  Session,
  connectHome,
  isStarting,
  type Place,
  type Remote,
  type StudioConnection,
  type SessionWatch,
} from "./session.ts";
import { homeURL, studioHome, type Address, type Home } from "./home.ts";
import { GoOnWith } from "./home-problem.ts";
import {
  homeName,
  homeNameAndAddress,
  knowConnectedHome,
  knowPlace,
  whereIs,
} from "./home-name.ts";
import { offerRename, type RenameHost } from "./rename-prompt.ts";
import { recognizeConfiguration } from "../editor/configuration/link-offer.ts";
import type { VersionStore } from "../editor/drafts/history/versions.ts";
import {
  mountedHome,
  type HomeWorkspace,
} from "../editor/workspace/home-workspace.ts";
import { takingItsTime } from "../editor/taking-its-time.ts";

export type PendingLogin = {
  accept(): Promise<void | SessionWatch>;
  discard(): void;
  // An access token lasts half an hour. Repairing Spook can take longer.
  renew?(signal: AbortSignal): Promise<string | undefined>;
};

// Without an address, a home is at the only one it has here.
export type Access =
  string | { token: string; address?: Address; watch?: SessionWatch };

export type SavedSignOut = (active: () => boolean) => Promise<void>;

export type ConnectionHost = {
  desktop: boolean;
  savedSignOut?(remote: Remote): SavedSignOut | undefined;
  mcpProxy?: typeof import("../desktop/mcp-proxy.ts").desktopMcp;
  registerTerminal?: typeof import("../desktop/terminal/profile.ts").registerTerminal;
  socket?: (url: string) => WebSocket;
  registerHandoff?: RegisterHandoff;
  // Which home somebody means, and where it can be. Without it, an address is
  // all there is to know about a home.
  place?(requested: Home): Promise<Home>;
  signIn(
    home: Home,
    signal: AbortSignal,
    stage?: (session: PendingLogin) => void,
    notice?: ConnectingNotice,
  ): PromiseLike<Access | undefined>;
  // Whether this home can connect without somebody there. Over plain HTTP,
  // that needs an address where somebody allowed it for good.
  mayResume?(home: string): Promise<boolean>;
  // Stops when this is not the home it should be. That can take a question,
  // and only somebody who asked for the connection gets one.
  recognise?(
    remote: Remote,
    attempt: { login: boolean; asked: boolean; signal: AbortSignal },
  ): Promise<void>;
  // Somebody connected, and has a moment for something that can wait.
  connected?(remote: Remote, current: () => boolean): void;
  // Asks for an address, starting with the one that did not work.
  askAddress?(home?: string): PromiseLike<Address | undefined>;
  // The app has its own home, and cannot do all that a desktop can.
  inStudio?: boolean;
  pick(): Promise<Home | undefined>;
  savedHomes?(): Promise<Home[]>;
  discoverHomes?(found: (home: Home) => void, finished: () => void): () => void;
  refresh(
    home: string,
    signal: AbortSignal,
    at?: Address,
  ): Promise<Access | undefined>;
  studio?: StudioConnection;
  // Sets up an integration in the home of the app, which has its own route.
  studioFlow?: FlowRequest;
  // Where earlier versions are kept. Without it, only in memory.
  versions?: VersionStore;
  probe?: ConnectionProbe;
} & Partial<RenameHost>;

function placeOf(home: string, access?: Access, where?: Address): Place {
  const address = typeof access === "object" ? access.address : undefined;
  return { home, address: address ?? where ?? homeURL(home) };
}

type Selection = {
  // A folder or a link belongs to one home, so no other address will do.
  exact?: boolean;
  // Connects again the way it was asked for, with everything that comes after.
  again?: (home: Home) => unknown;
};

// What this extension can talk about with Spook in a home.
export async function ownContract({
  extensionUri,
}: ExtensionContext): Promise<Contract> {
  const bytes = await workspace.fs.readFile(
    Uri.joinPath(extensionUri, "dist/contract.json"),
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}

// Only while a home is starting, which takes a minute or so.
const startCheck = 3000;

// Nobody has to answer a question that does not count any more.
async function untilAborted<T>(asking: Promise<T>, signal: AbortSignal) {
  let stop!: () => void;
  const aborted = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
  });
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([asking, aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

// Spook is not there yet. Only somebody who asked for the home hears about it.
function notInstalled(error: unknown) {
  return (
    error instanceof SetupRequired &&
    (error.issue === "missing" || error.issue === "unconfigured")
  );
}

// Neither a remote nor an away means there is no home, or a goodbye. The same
// remote again means that it finished starting.
export type Display = (remote?: Remote, away?: Away) => void;

export function connectionController(
  context: ExtensionContext,
  host: ConnectionHost,
  folder: HomeWorkspace | undefined,
  display: Display,
  guard?: ConstructorParameters<typeof Session>[1],
  // Home Assistant revoked or refused a sign-in, so nobody signed out here.
  // It is not certain when another home may have done that.
  signInEnded: (home: string, certain: boolean) => void = () => {},
) {
  const { desktop, pick, studio } = host;
  const signIn: ConnectionHost["signIn"] = (home, signal, stage, notice) =>
    timed("sign in", () => host.signIn(home, signal, stage, notice), signal);
  const refresh: ConnectionHost["refresh"] = (home, signal, at) =>
    timed("renew sign-in", () => host.refresh(home, signal, at), signal);
  // A connection to a home that may turn out to be another one.
  async function openHome(
    place: Place,
    token: string,
    agreement: Contract,
    closed: (reason?: string) => void,
    attempt: { login: boolean; asked: boolean; signal: AbortSignal },
    onboard?: SetupHandler,
  ) {
    const remote = await connectHome(
      place,
      token,
      version,
      agreement,
      closed,
      onboard,
      host.socket,
      attempt.signal,
    );
    try {
      await host.recognise?.(remote, attempt);
    } catch (error) {
      remote.client.close();
      throw error;
    }
    return remote;
  }
  const switchTo: Session["switchTo"] = (open, signal, watch) =>
    timed("connect", () => session.switchTo(open, signal, watch), signal);
  const version: string = context.extension.packageJSON.version;
  const reconnect = new Reconnect();
  const session = new Session((remote, lost) => {
    unremembered = !!lost && unsaved?.remote === lost.remote;
    if (unsaved && unsaved.remote !== remote) {
      unsaved.login?.discard();
      unsaved = undefined;
    }
    if (disposed) return;
    if (remote) knowConnectedHome(remote);
    if (lost) note("lost", { reason: lost.reason });
    if (lost && endsSignIn(lost.reason)) signInEnded(lost.remote.home, true);
    // Publish the reconnect target before the old debugger finishes detaching.
    if (remote && interactive && !interactive.signal.aborted)
      rememberHome(remote.home);

    away = undefined;
    if (lost && !saysGoodbye(lost.reason)) {
      const { home, name, client } = lost.remote;
      const retries =
        (lost.reason === "disconnected" || lost.reason === "timeout") &&
        canResume(home);
      away = {
        home,
        name,
        since: client.lastReceived?.() ?? Date.now(),
        state: retries ? "reconnecting" : "stopped",
      };
      display(undefined, away);
      if (retries && pending) deferredDrop = home;
      else if (retries) resume(home, false);
      return;
    }

    // Letting go of the home before this one can still take a moment.
    if (remote) connecting?.hide();
    display(remote);
    if (remote?.starting) void followStart(remote);
  }, guard);
  const workspaceKey = "spook.connectedHome";
  // Trust can be granted after activation, before the first connection.
  const canRemember = () =>
    desktop && workspace.isTrusted && !!workspace.workspaceFolders?.length;
  let target: string | undefined;
  let discovering: Promise<Remote | undefined> | undefined;
  let awaitingTrust = desktop && !workspace.isTrusted;
  // The rest of the extension asks about the startup while it registers, which
  // is before anything here has started.
  let started!: () => void;
  const hasStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let disposed = false;
  let away: Away | undefined;
  let restoring: Promise<Remote | undefined> | undefined;
  // Ends with the retry, or once waiting for the home stops making sense.
  let patience: Promise<Remote | undefined> | undefined;
  let triedAgain: ((ended?: Error) => void) | undefined;
  // Everybody who tries again before the home answered waits for this.
  let tryingAgain: Promise<Error | undefined> | undefined;
  let interactive: AbortController | undefined;
  let connecting: ConnectingNotice | undefined;
  let selectedHome: string | undefined;
  let pending: Promise<Remote | undefined> | undefined;
  let deferredDrop: string | undefined;
  // A pasted token is never saved. A login that could not be saved is kept
  // until its connection ends, as Home Assistant closes a revoked one.
  let unsaved: { remote: Remote; login?: PendingLogin } | undefined;
  let unremembered = false;
  function rememberHome(home?: string) {
    // A connection or disconnect in this window supersedes saved startup state.
    awaitingTrust = false;
    discovering = undefined;
    target = home;
    void commands.executeCommand("setContext", "spook.canReconnect", !!home);
    if (canRemember())
      void context.workspaceState.update(workspaceKey, resumable(target) ?? "");
  }

  const contract = () => ownContract(context);

  // Only known once the sign-in is saved, as the choice is kept with it.
  async function recallNetworkChoice(remote: Remote) {
    const { home } = remote;
    if (!plainHome(home) || !host.mayResume) return;
    const allows = await host.mayResume(home).catch(() => false);
    allowPlainHTTP(home, allows);
    if (allows && session.current === remote) rememberHome(home);
  }

  function canResume(home: string) {
    return (
      !!resumable(home) &&
      home === target &&
      (!!host.socket || typeof WebSocket !== "undefined")
    );
  }

  function updateAway(change: Pick<Away, "state" | "trying">) {
    if (!away || disposed) return;
    if (away.state === change.state && !away.trying === !change.trying) return;
    away = { ...away, trying: false, ...change };
    display(undefined, away);
  }

  // Everything that was kept for this home goes at once.
  function goodbye() {
    away = undefined;
    display();
  }

  // The connection can be back long before the home is.
  async function followStart(remote: Remote) {
    const connected = () => session.current === remote && !disposed;
    while (connected()) {
      await new Promise((resolve) => setTimeout(resolve, startCheck));
      if (!connected()) return;
      const config = await remote.client
        .request<{ state?: unknown }>("get_config")
        .catch(() => undefined);
      if (!config || isStarting(config)) continue;
      if (!connected()) return;
      remote.starting = false;
      display(remote);
      return;
    }
  }

  function resume(home: string, startup: boolean) {
    if (!canResume(home)) return;
    if (away?.state !== "reconnecting") {
      away = {
        home,
        ...away,
        state: "reconnecting",
        trying: false,
      };
      display(undefined, away);
    }
    let ended: { error?: Error } | undefined;
    let explained = false;
    let stopWaiting!: () => void;
    const waited = new Promise<undefined>((resolve) => {
      stopWaiting = () => resolve(undefined);
    });
    async function report(error: Error, signal: AbortSignal) {
      const current = () =>
        !signal.aborted && !disposed && target === home && !session.current;
      if (error instanceof SetupRequired) {
        if (current())
          void offerSetup(home, error.issue, current).then((retry) => {
            if (retry && current()) void select({ home });
          });
        return;
      }
      const message = await connectionFailure(error, whereIs(home));
      if (!current()) return;
      // Do not block startup or draft recovery on a notification.
      const action =
        home !== studioHome &&
        "code" in error &&
        ["auth_invalid", "not_accepted"].includes(String(error.code))
          ? t("Sign In")
          : t("Reconnect");
      void window.showWarningMessage(message, action).then((choice) => {
        if (choice && current()) void select({ home });
      });
    }
    // Do not repeat what the status bar already says: most errors only tell
    // that something went wrong that Try Again can fix.
    const worthTelling = (error: Error) =>
      error instanceof SetupRequired
        ? !notInstalled(error)
        : "code" in error &&
          [
            "client_too_old",
            "server_too_old",
            "home_assistant_too_old",
            "account_changed",
            "auth_invalid",
            "unauthorized",
            "not_accepted",
            "other_home",
            "unsure_home",
          ].includes(String(error.code));
    const restore = reconnect
      .run(
        startup,
        async (signal) => {
          if (desktop && !workspace.isTrusted) return;
          if (home === studioHome) {
            if (!studio || !workspace.isTrusted) return;
            const agreement = await contract();
            if (signal.aborted) return;
            return switchTo(
              (closed) => studio(version, agreement, closed, signal),
              signal,
            );
          }
          const access = await refresh(home, signal);
          const token = typeof access === "string" ? access : access?.token;
          if (!token || signal.aborted) return;
          const agreement = await contract();
          if (signal.aborted) return;
          return switchTo(
            (closed) =>
              openHome(placeOf(home, access), token, agreement, closed, {
                login: false,
                asked: false,
                signal,
              }),
            signal,
            typeof access === "object" ? access.watch : undefined,
          );
        },
        {
          failed(error, unanswered, signal) {
            const starting = error instanceof SetupRequired;
            // Home Assistant answers before Spook does, so this can pass too.
            const unproven = "code" in error && error.code === "unproven";
            triedAgain?.();
            updateAway({
              state: starting
                ? "starting"
                : unanswered
                  ? "unanswered"
                  : "reconnecting",
            });
            if (!unanswered) return;
            stopWaiting();
            if ((!starting && !unproven) || explained) return;
            explained = true;
            void report(error, signal);
          },
          async stopped(error, signal) {
            ended = { error };
            if (error && "code" in error && endsSignIn(error.code))
              signInEnded(home, !mayBeAnotherHome(error.code));
            if (error && worthTelling(error)) await report(error, signal);
          },
        },
      )
      .finally(() => {
        triedAgain?.(ended?.error);
        if (restoring !== restore) return;
        restoring = undefined;
        // It would hold on to the first connection for as long as VS Code runs.
        patience = undefined;
        if (!ended || session.current || disposed) return;
        const { error } = ended;
        const forgotten = error
          ? saysGoodbye("code" in error && error.code)
          : !unremembered;
        if (forgotten || away?.since === undefined) goodbye();
        else updateAway({ state: "stopped" });
      });
    restoring = restore;
    patience = Promise.race([restore, waited]);
    return patience;
  }

  function disconnect(home?: string) {
    // Connecting again reads this from the saved sign-in, if that still exists.
    if (home) allowPlainHTTP(home, false);
    if (home && home !== target && session.current?.home !== home) {
      if (home === selectedHome) interactive?.abort();
      return;
    }
    reconnect.cancel();
    if (home && interactive && selectedHome !== home) {
      // Signing out can finish while another home is being chosen or connected.
      rememberHome();
      if (away) goodbye();
      return session.disconnect(home, true);
    }
    interactive?.abort();
    rememberHome();
    return session.disconnect();
  }

  async function offerAnotherTry(
    message: string,
    home: Home,
    { exact, again = (home) => select(home) }: Selection,
  ) {
    const retry = { title: t("Try Again") };
    const change = { title: t("Change Address…") };
    const choice = await window.showErrorMessage(
      message,
      ...(exact || !host.askAddress || home.home === studioHome
        ? [retry]
        : [retry, change]),
    );
    if (!choice || pending || disposed) return;
    if (choice !== change) return void again(home);
    const address = await host.askAddress?.(whereIs(home.home));
    if (address && !pending && !disposed)
      again({ home: address, only: address });
  }

  async function connect(
    controller: AbortController,
    requested: Home | undefined,
    selection: Selection,
  ): Promise<Remote | undefined> {
    const { signal } = controller;
    let probe: ConnectionProbe | undefined;
    let login: PendingLogin | undefined;
    let settingUp = false;
    let attempt: Home | undefined;
    let where: Address | undefined;
    try {
      const mounted: Home | undefined =
        folder && !session.current ? { home: folder.home } : undefined;
      if (!requested && mounted) selection = { ...selection, exact: true };
      const selected = requested ?? mounted ?? (await pick());
      if (!selected || signal.aborted) return;
      // Signing out of it counts from here on, also while it is looked up.
      selectedHome = homeURL(selected.home);
      const placed = host.place ? await host.place(selected) : selected;
      if (signal.aborted) return;
      const home: string = homeURL(placed.home);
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
      attempt = { ...placed, home };
      where = placed.only ?? placed.addresses?.[0] ?? homeURL(home);
      knowPlace(home, where);
      const notice = connectingNotice(homeName(attempt), () =>
        controller.abort(),
      );
      connecting = notice;
      if (!app && host.probe) {
        notice.show();
        probe = host.probe;
        // Signing in looks which one of more addresses answers.
        if (placed.only || (placed.addresses?.length ?? 1) === 1)
          await lookForHome(where, probe, signal);
        if (signal.aborted) return;
      }
      const access = app
        ? undefined
        : await signIn(
            attempt,
            signal,
            (session) => {
              login = session;
            },
            notice,
          );
      let token = typeof access === "string" ? access : access?.token;
      if ((!app && !token) || signal.aborted) return;
      const agreement = await contract();
      const place = placeOf(home, access, where);
      const flow = app
        ? host.studioFlow
        : flowRequests(place.address, () => token);
      const steps = setup(place.address, flow, version, signal);
      const onboard: SetupHandler = (...step) => {
        // This asks its own questions, and can install something.
        notice.hide();
        settingUp = true;
        return steps(...step);
      };
      async function renewToken() {
        if (app) return;
        const renewed = login
          ? await login.renew?.(signal)
          : await refresh(home, signal, place.address);
        token =
          (typeof renewed === "string" ? renewed : renewed?.token) ?? token;
      }
      while (!signal.aborted) {
        notice.show();
        try {
          const remote = await switchTo(
            (closed) =>
              app
                ? studio!(version, agreement, closed, signal, onboard)
                : openHome(
                    place,
                    token!,
                    agreement,
                    closed,
                    { login: !!login, asked: true, signal },
                    onboard,
                  ),
            signal,
            typeof access === "object" ? access.watch : undefined,
          );
          if (!signal.aborted && session.current === remote) {
            if (typeof access === "string" && !login) unsaved = { remote };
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
            await recallNetworkChoice(remote);
            void offerRename(
              remote.home,
              host,
              () => session.current === remote,
            );
            host.connected?.(remote, () => session.current === remote);
          }
          return session.current === remote ? remote : undefined;
        } catch (error) {
          if (signal.aborted) return;
          notice.hide();
          if (error instanceof GoOnWith) {
            login?.discard();
            login = undefined;
            return connect(controller, error.home, selection);
          }
          if (error instanceof SetupHandled) {
            if (!error.retry) return;
            await renewToken();
            continue;
          }
          if (!(error instanceof SetupRequired)) throw error;
          const offer = offerSetup(home, error.issue, () => !signal.aborted);
          if (!(await untilAborted(offer, signal))) return;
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
      if (
        attempt &&
        error instanceof Error &&
        "code" in error &&
        endsSignIn(error.code)
      )
        signInEnded(attempt.home, !mayBeAnotherHome(error.code));
      const message =
        attempt && noAnswer(error)
          ? t(
              "No answer from {0}. Is it on, and are you on the same network?",
              homeNameAndAddress(attempt),
            )
          : await connectionFailure(error, where, probe, signal);
      if (signal.aborted) return;
      // Trying again starts over, and setting up Spook must never run twice.
      if (attempt && !settingUp && worthAnotherTry(error))
        void offerAnotherTry(message, attempt, selection);
      else void window.showErrorMessage(message);
      return;
    } finally {
      connecting?.hide();
      connecting = undefined;
      login?.discard();
    }
  }

  function select(requested?: Home, selection: Selection = {}) {
    if (disposed || (pending && requested && requested.home !== selectedHome))
      return Promise.resolve(undefined);
    if (pending) return pending;
    const interrupted = restoring && target;
    reconnect.cancel();
    discovering = undefined;
    interactive = new AbortController();
    pending = connect(interactive, requested, selection).finally(() => {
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

  function nextTry() {
    return (tryingAgain ??= takingItsTime(
      new Promise<Error | undefined>((resolve) => {
        triedAgain = resolve;
      }),
    ).finally(() => {
      tryingAgain = undefined;
    }));
  }

  async function reconnectHome() {
    if (pending || disposed) return;
    // Without trust only signing in again works, never a saved sign-in.
    if (restoring && (!desktop || workspace.isTrusted)) {
      updateAway({ state: away?.state ?? "reconnecting", trying: true });
      reconnect.tryNow();
      const ended = await nextTry();
      // The retry itself says nothing about this, but here somebody asked.
      if (!notInstalled(ended) || session.current || pending || disposed)
        return;
    }
    const home = session.current?.home ?? away?.home ?? target;
    if (home) await select({ home });
    else
      void window.showInformationMessage(
        t("Connect to a home before reconnecting."),
      );
  }

  // Another account at the same address is another person's home.
  function forget(home: string) {
    if (away?.home === home) goodbye();
  }

  const linked = async (home: string) => {
    if (disposed || !workspace.isTrusted) return;
    return connectLinkedHome(home, {
      pinned: folder?.home,
      desktop,
      current: session.current,
      pending,
      selectedHome,
      select: (requested) => select(requested, { exact: true }),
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
    commands.registerCommand("spook.tryAgain", reconnectHome),
    window.onDidChangeWindowState(({ focused }) => {
      if (focused) reconnect.tryNow(2000);
    }),
  );

  function restoreStartup(afterTrust = false) {
    if (!canRemember()) return;
    // VS Code starts over when a second folder joins a window, and that new
    // window was never connected. The folder of a home still says which home.
    const saved =
      context.workspaceState.get<string>(workspaceKey) ??
      (folder ? undefined : mountedHome(context));
    const plain = plainHome(saved ?? folder?.home);
    if (plain && host.mayResume && (!folder || folder.home === plain)) {
      // Only the saved sign-in knows whether somebody allowed plain HTTP.
      const check = host
        .mayResume(plain)
        .catch(() => false)
        .then((allows) => {
          if (discovering !== check) return;
          discovering = undefined;
          if (disposed || !canRemember()) return;
          allowPlainHTTP(plain, allows);
          restoreHome(saved, afterTrust);
          return patience ?? pending;
        });
      discovering = check;
      return;
    }
    restoreHome(saved, afterTrust);
  }

  function restoreHome(saved: string | undefined, afterTrust: boolean) {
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
    started();
  }

  return {
    session,
    start,
    select,
    disconnect,
    linked,
    forget,
    tryAgain: reconnectHome,
    disconnected: () =>
      !disposed && !session.current && !away && !pending && !discovering,
    async startup() {
      await hasStarted;
      return restoring ? patience : (pending ?? discovering);
    },
  };
}
