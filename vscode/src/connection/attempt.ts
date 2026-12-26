import { window, workspace } from "vscode";

import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";
import { t } from "../i18n.ts";
import { timed } from "../log.ts";
import type { Opening } from "../protocol/client.ts";
import { flowRequests } from "../protocol/onboarding/config-flow.ts";
import {
  SetupHandled,
  type SetupHandler,
  SetupRequired,
} from "../protocol/setup.ts";
import { errorCode } from "../protocol/values.ts";
import { type ConnectingNotice, connectingNotice } from "./connecting.ts";
import {
  connectionFailure,
  lookForHome,
  noAnswer,
  worthAnotherTry,
} from "./diagnosis.ts";
import { offerAnotherTry } from "./failure-notice.ts";
import { type Address, type Home, homeURL, studioHome } from "./home.ts";
import { homeName, homeNameAndAddress, knowPlace } from "./home-name.ts";
import { GoOnWith, HomeProblem, sessionChanged } from "./home-problem.ts";
import type { Access, ConnectionHost, PendingLogin } from "./host.ts";
import { setup } from "./onboarding.ts";
import {
  type ConnectionTools,
  openHome,
  ownContract,
  ownVersion,
  partsOf,
  renewSignIn,
  switchSession,
} from "./opening.ts";
import { endsSignIn, mayBeAnotherHome } from "./reasons.ts";
import type { Remote, SessionWatch } from "./session.ts";
import { offerSetup } from "./setup.ts";

export type Selection = {
  // A folder or a link belongs to one home, so no other address will do.
  exact?: boolean;
  // Connects again the way it was asked for, with everything that comes after.
  again?: (home: Home) => unknown;
  // What can wait is asked by whoever connects, as the window may start over.
  quiet?: boolean;
};

type Steps = {
  // This connection has no sign-in to come back with.
  notSaved(remote: Remote, login?: PendingLogin): void;
  // The sign-in is saved now, and with it whether plain HTTP is allowed.
  saved(remote: Remote): Promise<void>;
  signInEnded(home: string, certain: boolean): void;
  // The person has a moment for what can wait.
  connected(remote: Remote): void;
  // Nothing is connecting by now.
  idle(): boolean;
  again(home: Home): unknown;
};

// Where to look for a home first.
function firstAddress({ home, only, addresses }: Home) {
  return only ?? addresses?.[0] ?? homeURL(home);
}

// Why this window cannot connect to a home, wherever that is.
function impossible(home: string, { socket, studio }: ConnectionHost) {
  if (!socket && typeof WebSocket === "undefined")
    return t("Update VS Code to an extension host with WebSocket support.");
  if (home === studioHome && (!studio || !workspace.isTrusted))
    return t("Open this home in a trusted Studio Code Server workspace.");
}

// A question that does not count any more needs no answer.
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

// One try to connect, from the moment a person asks for it until the home is
// there or not. It tells what went wrong itself.
export class ConnectionAttempt {
  // The home that was chosen. The person can still be choosing one.
  home?: string;
  // The home of this window that dropped in the meantime. What to do about it
  // waits for the end of the attempt.
  dropped?: string;
  private readonly tools: ConnectionTools;
  private readonly folder?: HomeWorkspace;
  private readonly again: (home: Home) => unknown;
  private readonly steps: Steps;
  private readonly controller = new AbortController();
  private place?: Home;
  private notice?: ConnectingNotice;
  // A new sign-in, until it is saved.
  private login?: PendingLogin;
  private settingUp = false;
  private exact: boolean;
  private readonly quiet: boolean;

  constructor(
    tools: ConnectionTools,
    folder: HomeWorkspace | undefined,
    selection: Selection,
    steps: Steps,
  ) {
    this.tools = tools;
    this.folder = folder;
    this.exact = !!selection.exact;
    this.quiet = !!selection.quiet;
    this.again = selection.again ?? steps.again;
    this.steps = steps;
  }

  get cancelled() {
    return this.controller.signal.aborted;
  }

  cancel() {
    this.controller.abort();
  }

  hideNotice() {
    this.notice?.hide();
  }

  // Starts over with another home when that is the one that answered.
  async run(requested?: Home): Promise<Remote | undefined> {
    const { host } = this.tools;
    const { signal } = this.controller;
    this.place = undefined;
    this.settingUp = false;
    try {
      const chosen = requested ?? this.folderHome() ?? (await host.pick());
      if (!chosen || signal.aborted) return;
      // Signing out of it counts from here on, also while it is looked up.
      this.home = homeURL(chosen.home);
      const placed = host.place ? await host.place(chosen) : chosen;
      if (signal.aborted) return;
      const home = homeURL(placed.home);
      this.home = home;
      const problem = impossible(home, host);
      if (problem) {
        void window.showErrorMessage(problem);
        return;
      }

      const place = { ...placed, home };
      this.place = place;
      knowPlace(home, firstAddress(place));
      this.notice = connectingNotice(homeName(place), () => this.cancel());
      if (home === studioHome) return await this.connect(place);

      if (host.probe) {
        this.notice.show();
        // Signing in looks which one of more addresses answers.
        if (place.only || (place.addresses?.length ?? 1) === 1)
          await lookForHome(firstAddress(place), host.probe, signal);
        if (signal.aborted) return;
      }
      const access = await this.signIn(place);
      if (!partsOf(access).token || signal.aborted) return;
      return await this.connect(place, access);
    } catch (error) {
      await this.explain(error);
      return;
    } finally {
      this.hideNotice();
      this.notice = undefined;
      this.login?.discard();
      this.login = undefined;
    }
  }

  // The folder in this window can belong to a home, and then no other will do.
  private folderHome(): Home | undefined {
    if (!this.folder || this.tools.session.current) return;
    this.exact = true;
    return { home: this.folder.home };
  }

  private signIn(place: Home) {
    const { signal } = this.controller;
    const stage = (login: PendingLogin) => {
      this.login = login;
    };
    return timed(
      "sign in",
      () => this.tools.host.signIn(place, signal, stage, this.notice),
      signal,
    );
  }

  // Studio Code Server has no access of its own: it goes by way of the
  // Supervisor.
  private async connect(place: Home, access?: Access) {
    const { context, host, session } = this.tools;
    const { signal } = this.controller;
    const { home } = place;
    const inStudio = home === studioHome;
    const { address = firstAddress(place), watch } = partsOf(access);
    let { token } = partsOf(access);

    const version = ownVersion(context);
    const contract = await ownContract(context);
    const flow = inStudio
      ? host.studioFlow
      : flowRequests(address, () => token, host.send);
    const steps = setup(address, flow, version, signal);
    const onboard: SetupHandler = (...step) => {
      // This asks its own questions, and can install something.
      this.hideNotice();
      this.settingUp = true;
      return steps(...step);
    };
    const open = (closed: Opening["closed"]) => {
      const opening = { version, contract, closed, setup: onboard, signal };
      if (inStudio) return host.studio!(opening);
      const attempt = { login: !!this.login, asked: true, signal };
      return openHome(host, { home, address }, token!, opening, attempt);
    };

    // Once more after every step that sets up Spook there.
    while (!signal.aborted) {
      this.notice?.show();
      try {
        const remote = await switchSession(session, open, signal, watch);
        return await this.arrived(remote, access);
      } catch (error) {
        if (signal.aborted) return;
        this.hideNotice();
        if (error instanceof GoOnWith) {
          this.login?.discard();
          this.login = undefined;
          return this.run(error.home);
        }
        if (watch && (await this.lostAddress(home, address)))
          throw sessionChanged(home);
        if (!(await this.spookIsSetUp(home, error))) return;
        if (inStudio) continue;
        const renewed = await this.renewToken(home, address);
        // Only a saved sign-in has a watch. Without a new token, it or this
        // address is not of the home any more. A pasted token stays as it is.
        if (watch && !renewed) throw sessionChanged(home);
        token = renewed ?? token;
      }
    }
  }

  // Another window can remove the address while this connects or has a question
  // open. Then that is the reason, whatever went wrong with the connection.
  private async lostAddress(home: string, address: Address) {
    const saved = await this.tools.host.savedHomes?.().catch(() => []);
    const { addresses } = saved?.find((item) => item.home === home) ?? {};
    return !!addresses && !addresses.includes(address);
  }

  // Whether it makes sense to try again. Everything that has nothing to do with
  // setting up Spook ends the attempt.
  private async spookIsSetUp(home: string, error: unknown) {
    if (error instanceof SetupHandled) return error.retry;
    if (!(error instanceof SetupRequired)) throw error;
    const { signal } = this.controller;
    const offer = offerSetup(home, error.issue, () => !signal.aborted);
    return untilAborted(offer, signal);
  }

  private async renewToken(home: string, address: Address) {
    const { signal } = this.controller;
    const renewed = this.login
      ? await this.login.renew?.(signal)
      : await renewSignIn(this.tools.host, home, signal, address);
    return partsOf(renewed).token;
  }

  private async arrived(remote: Remote, access?: Access) {
    const { session } = this.tools;
    const { login } = this;
    const current = () => session.current === remote;
    if (!this.cancelled && current()) {
      if (login) {
        this.login = undefined;
        if (!(await this.saveLogin(remote, login))) return;
      } else if (typeof access === "string") {
        this.steps.notSaved(remote);
      }
      await this.steps.saved(remote);
      if (!this.quiet) this.steps.connected(remote);
    }
    return current() ? remote : undefined;
  }

  // A new sign-in is only saved once its connection works. Says whether to go on
  // with that connection.
  private async saveLogin(remote: Remote, login: PendingLogin) {
    const { session } = this.tools;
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
      this.steps.notSaved(remote, login);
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

  private async explain(error: unknown) {
    const { place, steps } = this;
    const { host } = this.tools;
    const { signal } = this.controller;
    const code = errorCode(error);
    if (signal.aborted || code === "account_cancelled") return;
    if (place && endsSignIn(code))
      steps.signInEnded(place.home, !mayBeAnotherHome(code));

    const where = place && firstAddress(place);
    const probe = place && place.home !== studioHome ? host.probe : undefined;
    const message =
      place && noAnswer(error)
        ? t(
            "No answer from {0}. Is it on, and are you on the same network?",
            homeNameAndAddress(place),
          )
        : await connectionFailure(error, where, probe, signal);
    if (signal.aborted) return;

    // Trying again starts over, and setting up Spook must never run twice.
    if (place && !this.settingUp && worthAnotherTry(error))
      void offerAnotherTry(message, place, {
        askAddress: this.exact ? undefined : host.askAddress,
        past: error instanceof HomeProblem ? error.past : undefined,
        getPast: host.getPast,
        idle: steps.idle,
        again: this.again,
      });
    else void window.showErrorMessage(message);
  }
}
