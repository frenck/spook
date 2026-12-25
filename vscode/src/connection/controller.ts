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
import type { Opening } from "../protocol/client.ts";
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
import { errorCode } from "../protocol/values.ts";
import { offerSetup } from "./setup.ts";
import { connectingNotice, type ConnectingNotice } from "./connecting.ts";
import {
  connectionFailure,
  lookForHome,
  noAnswer,
  worthAnotherTry,
  type ConnectionProbe,
} from "./diagnosis.ts";
import type { Away } from "./away.ts";
import {
  notInstalled,
  offerAnotherTry,
  tellNotBack,
  worthTelling,
} from "./failure-notice.ts";
import { endsSignIn, mayBeAnotherHome, saysGoodbye } from "./reasons.ts";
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
} from "./home-name.ts";
import { offerRename, type RenameHost } from "./rename-prompt.ts";
import { startupHome } from "./startup.ts";
import type { VersionStore } from "../editor/drafts/history/versions.ts";
import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";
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
    // Nothing of a new sign-in is saved before its connection works.
    stage: (session: PendingLogin) => void,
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

function partsOf(access?: Access): Partial<Exclude<Access, string>> {
  return typeof access === "string" ? { token: access } : (access ?? {});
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

// Only while a home is starting, which takes a minute or so.
const startCheck = 3000;

// The connection can be back long before the home is.
async function followStart(
  remote: Remote,
  connected: () => boolean,
  started: (remote: Remote) => void,
) {
  while (connected()) {
    await new Promise((resolve) => setTimeout(resolve, startCheck));
    if (!connected()) return;
    const config = await remote.client
      .request<{ state?: unknown }>("get_config")
      .catch(() => undefined);
    if (!config || isStarting(config)) continue;
    if (!connected()) return;
    remote.starting = false;
    started(remote);
    return;
  }
}

// Everybody who tries again before the home answered waits for the same answer.
function sharedTry() {
  let waiting: Promise<Error | undefined> | undefined;
  let answer: ((ended?: Error) => void) | undefined;
  return {
    next: () =>
      (waiting ??= takingItsTime(
        new Promise<Error | undefined>((resolve) => {
          answer = resolve;
        }),
      ).finally(() => {
        waiting = undefined;
      })),
    // With the error that ended the retry, when that is what happened.
    answered: (ended?: Error) => answer?.(ended),
  };
}

// Neither a remote nor an away means there is no home, or a goodbye. The same
// remote again means that it finished starting.
export type Display = (remote?: Remote, away?: Away) => void;

// The one connection of this window. Somebody asks for it (`select`), or it
// comes back by itself (`resume`): at the start, and after a drop. Only one of
// the two runs at a time, and somebody who asks goes first.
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
  const version: string = context.extension.packageJSON.version;
  let disposed = false;

  // The home to come back to. It stays after a drop, until somebody connects to
  // another one or disconnects.
  let target: string | undefined;
  // The home that dropped without a goodbye, until it is back.
  let away: Away | undefined;

  // Coming back by itself, for as long as that goes on.
  let restoring: Promise<Remote | undefined> | undefined;
  // Ends with the retry, or once waiting for the home stops making sense.
  let patience: Promise<Remote | undefined> | undefined;

  // From the moment somebody asks for a home, until it is there or not. The
  // other three only have something for as long as that takes.
  let pending: Promise<Remote | undefined> | undefined;
  let interactive: AbortController | undefined;
  let selectedHome: string | undefined;
  let connecting: ConnectingNotice | undefined;
  // The target dropped in the meantime. What to do about it waits.
  let deferredDrop: string | undefined;

  // A pasted token is never saved. A login that could not be saved is kept
  // until its connection ends, as Home Assistant closes a revoked one.
  let unsaved: { remote: Remote; login?: PendingLogin } | undefined;
  // The last connection that dropped was one of those.
  let unremembered = false;

  // The rest of the extension asks about the startup while it registers, which
  // is before anything here has started.
  let started!: () => void;
  const hasStarted = new Promise<void>((resolve) => {
    started = resolve;
  });

  const triedAgain = sharedTry();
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
    if (remote?.starting)
      void followStart(
        remote,
        () => session.current === remote && !disposed,
        display,
      );
  }, guard);
  const atStart = startupHome(context, host, folder, {
    busy: () => disposed || !!session.current || !!pending || !!restoring,
    goBack(home) {
      target = home;
      void commands.executeCommand("setContext", "spook.canReconnect", true);
      return resume(home, true);
    },
    connect: () => select(),
  });

  const signIn: ConnectionHost["signIn"] = (home, signal, stage, notice) =>
    timed("sign in", () => host.signIn(home, signal, stage, notice), signal);
  const refresh: ConnectionHost["refresh"] = (home, signal, at) =>
    timed("renew sign-in", () => host.refresh(home, signal, at), signal);
  const switchTo: Session["switchTo"] = (open, signal, watch) =>
    timed("connect", () => session.switchTo(open, signal, watch), signal);

  // A connection to a home that may turn out to be another one.
  async function openHome(
    place: Place,
    token: string,
    opening: Opening,
    attempt: { login: boolean; asked: boolean; signal: AbortSignal },
  ) {
    const remote = await connectHome(place, token, opening, host.socket);
    try {
      await host.recognise?.(remote, attempt);
    } catch (error) {
      remote.client.close();
      throw error;
    }
    return remote;
  }

  function rememberHome(home?: string) {
    target = home;
    void commands.executeCommand("setContext", "spook.canReconnect", !!home);
    atStart.remember(home);
  }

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

  // Connects with the sign-in that is saved, so nobody has to be there.
  async function reopen(home: string, signal: AbortSignal) {
    if (desktop && !workspace.isTrusted) return;
    if (home === studioHome) {
      if (!studio || !workspace.isTrusted) return;
      const contract = await ownContract(context);
      if (signal.aborted) return;
      return switchTo(
        (closed) => studio({ version, contract, closed, signal }),
        signal,
      );
    }

    const access = await refresh(home, signal);
    const { token, address = homeURL(home), watch } = partsOf(access);
    if (!token || signal.aborted) return;
    const contract = await ownContract(context);
    if (signal.aborted) return;
    return switchTo(
      (closed) =>
        openHome(
          { home, address },
          token,
          { version, contract, closed, signal },
          { login: false, asked: false, signal },
        ),
      signal,
      watch,
    );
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
    const tell = (error: Error, signal: AbortSignal) =>
      tellNotBack(
        error,
        home,
        () =>
          !signal.aborted && !disposed && target === home && !session.current,
        () => select({ home }),
      );

    const restore = reconnect
      .run(startup, (signal) => reopen(home, signal), {
        failed(error, unanswered, signal) {
          const starting = error instanceof SetupRequired;
          // Home Assistant answers before Spook does, so this can pass too.
          const unproven = errorCode(error) === "unproven";
          triedAgain.answered();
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
          void tell(error, signal);
        },
        async stopped(error, signal) {
          ended = { error };
          const code = errorCode(error);
          if (endsSignIn(code)) signInEnded(home, !mayBeAnotherHome(code));
          if (error && worthTelling(error)) await tell(error, signal);
        },
      })
      .finally(() => {
        triedAgain.answered(ended?.error);
        if (restoring !== restore) return;
        restoring = undefined;
        // It would hold on to the first connection for as long as VS Code runs.
        patience = undefined;
        if (!ended || session.current || disposed) return;
        const { error } = ended;
        const forgotten = error ? saysGoodbye(errorCode(error)) : !unremembered;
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

  // Why this window cannot connect to a home, wherever that is.
  function impossible(home: string) {
    if (!host.socket && typeof WebSocket === "undefined")
      return t("Update VS Code to an extension host with WebSocket support.");
    if (home === studioHome && (!studio || !workspace.isTrusted))
      return t("Open this home in a trusted Studio Code Server workspace.");
  }

  // A new sign-in is only saved once its connection works. Says whether to go on
  // with that connection.
  async function saveLogin(remote: Remote, login: PendingLogin) {
    let watch: void | SessionWatch;
    try {
      watch = await login.accept();
    } catch {
      if (session.current !== remote) {
        login.discard();
        return false;
      }
      void window.showWarningMessage(
        t("Connected, but this sign-in could not be remembered."),
      );
      unsaved = { remote, login };
      return true;
    }

    try {
      if (watch) await session.watchSaved(remote, watch);
      return true;
    } catch {
      if (session.current !== remote) return false;
      remote.client.close();
      void window.showWarningMessage(
        t(
          "Disconnected because the saved Home Assistant sign-in could not be verified.",
        ),
      );
      return false;
    }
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
      const chosen = requested ?? mounted ?? (await pick());
      if (!chosen || signal.aborted) return;
      // Signing out of it counts from here on, also while it is looked up.
      selectedHome = homeURL(chosen.home);
      const placed = host.place ? await host.place(chosen) : chosen;
      if (signal.aborted) return;
      const home: string = homeURL(placed.home);
      selectedHome = home;
      const problem = impossible(home);
      if (problem) {
        void window.showErrorMessage(problem);
        return;
      }

      attempt = { ...placed, home };
      const { only, addresses } = placed;
      const app = home === studioHome;
      where = only ?? addresses?.[0] ?? homeURL(home);
      knowPlace(home, where);

      const notice = connectingNotice(homeName(attempt), () =>
        controller.abort(),
      );
      connecting = notice;
      if (!app && host.probe) {
        notice.show();
        probe = host.probe;
        // Signing in looks which one of more addresses answers.
        if (only || (addresses?.length ?? 1) === 1)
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
      let { token } = partsOf(access);
      const { address = where, watch } = partsOf(access);
      if ((!app && !token) || signal.aborted) return;
      const contract = await ownContract(context);
      const flow = app ? host.studioFlow : flowRequests(address, () => token);
      const steps = setup(address, flow, version, signal);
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
          : await refresh(home, signal, address);
        token = partsOf(renewed).token ?? token;
      }

      // Once more after every step that sets up Spook there.
      while (!signal.aborted) {
        notice.show();
        try {
          const remote = await switchTo(
            (closed) => {
              const opening = {
                version,
                contract,
                closed,
                setup: onboard,
                signal,
              };
              return app
                ? studio!(opening)
                : openHome({ home, address }, token!, opening, {
                    login: !!login,
                    asked: true,
                    signal,
                  });
            },
            signal,
            watch,
          );
          const current = () => session.current === remote;
          if (!signal.aborted && current()) {
            if (typeof access === "string" && !login) unsaved = { remote };
            if (login) {
              const accepted = login;
              login = undefined;
              if (!(await saveLogin(remote, accepted))) return;
            }
            await recallNetworkChoice(remote);
            void offerRename(remote.home, host, current);
            host.connected?.(remote, current);
          }
          return current() ? remote : undefined;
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
      const code = errorCode(error);
      if (signal.aborted || code === "account_cancelled") return;
      if (attempt && endsSignIn(code))
        signInEnded(attempt.home, !mayBeAnotherHome(code));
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
        void offerAnotherTry(message, attempt, {
          askAddress: selection.exact ? undefined : host.askAddress,
          idle: () => !pending && !disposed,
          again: selection.again ?? select,
        });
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
    atStart.cancel();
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

  async function reconnectHome() {
    if (pending || disposed) return;
    // Without trust only signing in again works, never a saved sign-in.
    if (restoring && (!desktop || workspace.isTrusted)) {
      updateAway({ state: away?.state ?? "reconnecting", trying: true });
      reconnect.tryNow();
      const ended = await triedAgain.next();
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
        atStart.cancel();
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

  return {
    session,
    start() {
      atStart.start();
      started();
    },
    select,
    disconnect,
    linked,
    forget,
    tryAgain: reconnectHome,
    disconnected: () =>
      !disposed && !session.current && !away && !pending && !atStart.looking(),
    async startup() {
      await hasStarted;
      return restoring ? patience : (pending ?? atStart.looking());
    },
  };
}
