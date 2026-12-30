import { window, workspace } from "vscode";

import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";
import { t } from "../i18n.ts";
import { timed } from "../log.ts";
import type { Opening } from "../protocol/client.ts";
import { flowRequests } from "../protocol/onboarding/config-flow.ts";
import {
  SetupHandled,
  type SetupHandler,
  type SetupIssue,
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
import {
  endsSignIn,
  mayBeAnotherHome,
  wantsAnotherAddress,
} from "./reasons.ts";
import { mayPass } from "./reconnect.ts";
import type { Remote, SessionWatch } from "./session.ts";
import { offerSetup } from "./setup.ts";
import type { Unready } from "./status-bar.ts";
import { type Wait, waitForSpook } from "./waiting.ts";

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
  // The person wants this home, so nothing on the screen is about another one.
  chosen(home: string): void;
  // What keeps Spook from running there, or that nothing is known to.
  unready(state?: Unready): void;
  // Nothing is connecting by now.
  idle(): boolean;
  again(home: Home): unknown;
};

// Where to look for a home first.
function firstAddress({ home, only, addresses }: Home) {
  return only ?? addresses?.[0] ?? homeURL(home);
}

// Two choices are the same when they are about one home, and leave as much open
// about where that is.
function sameChoice(one: Home, two: Home) {
  return (
    one.home === two.home &&
    one.only === two.only &&
    String(one.except) === String(two.except)
  );
}

// Why this window cannot connect to a home, wherever that is.
function impossible(home: string, { socket, studio }: ConnectionHost) {
  if (!socket && typeof WebSocket === "undefined")
    return t("Update VS Code to an extension host with WebSocket support.");
  if (home === studioHome && (!studio || !workspace.isTrusted))
    return t("Open this home in a trusted Studio Code Server workspace.");
}

// What does not count any more is not waited for, like a question that is still
// on the screen.
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal) {
  let stop!: () => void;
  const aborted = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
  });
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

// One choice of a person, from the moment they make it until the home is there or
// not. It tells what went wrong itself.
export class ConnectionAttempt {
  // Who asked for this does what comes after it.
  quiet: boolean;
  private readonly tools: ConnectionTools;
  private again: (home: Home) => unknown;
  private readonly steps: Steps;
  private readonly controller = new AbortController();
  private readonly exact: boolean;
  // What was asked for, and which home that turned out to be. Without either,
  // the person is still choosing.
  private asked?: Home;
  private place?: Home;
  private notice?: ConnectingNotice;
  // Set for as long as the answer to one is awaited.
  private question?: "offer" | "setup";
  // Looks whether Spook is there by now. It lasts over every restart and every
  // question in between, until the home is there or its time is up.
  private wait?: Wait;
  // Something was done about Spook from here.
  private setUp = false;
  // A new sign-in, until it is saved.
  private login?: PendingLogin;
  // The connection this opened. The window has it from when the session does.
  private remote?: Remote;
  // The home takes no VS Code at an address this tried. That is what to tell
  // when no other one answers.
  private refusal?: unknown;

  constructor(
    tools: ConnectionTools,
    folder: HomeWorkspace | undefined,
    requested: Home | undefined,
    selection: Selection,
    steps: Steps,
  ) {
    // The folder in this window can belong to a home, and then no other will do.
    const pinned = !requested && !tools.session.current ? folder : undefined;
    this.tools = tools;
    this.asked = requested ?? (pinned && { home: pinned.home });
    this.exact = !!selection.exact || !!pinned;
    this.quiet = !!selection.quiet;
    this.again = selection.again ?? steps.again;
    this.steps = steps;
  }

  // Which home this is for. What was asked for counts until it is looked up.
  get home() {
    return (this.place ?? this.asked)?.home;
  }

  get cancelled() {
    return this.controller.signal.aborted;
  }

  // The home is there. Letting go of the one before it can still take a moment,
  // and so can saving the sign-in.
  private get arrived() {
    return !!this.remote && this.remote === this.tools.session.current;
  }

  // Whether this is what the person asks for already. When it is their turn, here
  // or in Home Assistant, asking again starts over.
  covers(requested?: Home) {
    const { question, wait } = this;
    const theirTurn = question ? question === "offer" : !!wait;
    if (this.cancelled || (theirTurn && !this.arrived)) return false;
    return (
      !requested ||
      [this.asked, this.place].some(
        (known) => known && sameChoice(known, requested),
      )
    );
  }

  // Somebody else asked for the same. What they do after it comes on top, also
  // when it takes another try.
  join({ again, quiet }: Selection) {
    this.quiet ||= !!quiet;
    this.again = again ?? this.again;
  }

  cancel() {
    this.controller.abort();
  }

  // The person chose something else. That takes back everything but a home that
  // is there.
  giveWay() {
    if (!this.arrived) this.cancel();
  }

  hideNotice() {
    this.notice?.hide();
  }

  // Ends as soon as this is cancelled, whatever is still on the screen. Once the
  // window has the home, it only ends when the sign-in is saved as well.
  async run(): Promise<Remote | undefined> {
    const { signal } = this.controller;
    try {
      const remote = await untilAborted(this.reach(this.asked), signal);
      return remote && (await this.keep(remote));
    } finally {
      this.hideNotice();
      this.discardLogin();
    }
  }

  // Starts over with another home when that is the one that answered.
  private async reach(asked?: Home): Promise<Remote | undefined> {
    const { host } = this.tools;
    const { signal } = this.controller;
    this.asked = asked;
    this.place = undefined;
    this.setUp = false;
    try {
      this.asked ??= await host.pick();
      if (!this.asked || signal.aborted) return;
      const placed = host.place ? await host.place(this.asked) : this.asked;
      if (signal.aborted) return;
      const home = homeURL(placed.home);
      const place = { ...placed, home };
      this.place = place;
      this.steps.chosen(home);
      const problem = impossible(home, host);
      if (problem) {
        void window.showErrorMessage(problem);
        return;
      }

      knowPlace(home, firstAddress(place));
      this.notice = connectingNotice(
        t("Connecting to {0}…", homeName(place)),
        () => this.cancel(),
      );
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
      const refused = this.refusal && error instanceof Error && mayPass(error);
      await this.explain(refused ? this.refusal : error);
      return;
    }
  }

  private discardLogin() {
    this.login?.discard();
    this.login = undefined;
  }

  private signIn(place: Home) {
    const { signal } = this.controller;
    const stage = (login: PendingLogin) => {
      this.login = login;
      if (signal.aborted) this.discardLogin();
    };
    return timed(
      "sign in",
      () =>
        this.tools.host.signIn(place, signal, stage, this.notice, (answer) =>
          this.ask("offer", answer),
        ),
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
    const onboard: SetupHandler = async (...step) => {
      const [found, request] = step;
      const seen = (issue: SetupIssue) => this.steps.unready({ place, issue });
      seen(found.issue);
      if (this.wait?.goesOnWith(found)) {
        await this.wait.untilTheyAreDone(request, seen);
        return "retry";
      }

      // This asks its own questions, and can install something.
      this.hideNotice();
      this.setUp = true;
      return this.ask("setup", steps(...step));
    };
    const open = async (closed: Opening["closed"]) => {
      const opening = { version, contract, closed, setup: onboard, signal };
      const attempt = { login: !!this.login, asked: true, signal };
      this.remote = inStudio
        ? await host.studio!(opening)
        : await openHome(host, { home, address }, token!, opening, attempt);
      return this.remote;
    };

    // Once more after every step that sets up Spook there.
    for (let again = false; !signal.aborted; again = true) {
      this.notice?.show();
      try {
        if (again && !inStudio) {
          const renewed = await this.renewToken(home, address);
          // Only a saved sign-in has a watch. Without a new token, it or this
          // address is not of the home any more. A pasted token stays as it is.
          if (watch && !renewed) throw sessionChanged(home);
          token = renewed ?? token;
        }
        const remote = await switchSession(session, open, signal, watch);
        if (typeof access === "string" && !this.login && this.arrived)
          this.steps.notSaved(remote);
        return remote;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof SetupHandled) {
          if (!error.retry) return;
          this.steps.unready();
          continue;
        }
        if (error instanceof SetupRequired)
          this.steps.unready({ place, issue: error.issue });
        if (this.wait?.lasts() && error instanceof Error && mayPass(error)) {
          await this.wait.untilNextConnection();
          continue;
        }

        this.wait = undefined;
        this.hideNotice();
        if (error instanceof GoOnWith) {
          this.discardLogin();
          return this.reach(error.home);
        }
        const lost = watch && (await this.lostAddress(home, address));
        if (signal.aborted) return;
        if (lost) throw sessionChanged(home);
        const others = this.othersAfter(place, address, error);
        if (others) {
          this.refusal ??= error;
          this.discardLogin();
          return this.reach(others);
        }
        if (!(error instanceof SetupRequired)) throw error;
        if (!(await this.askForSetup(home, error.issue))) return;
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

  // The same home without the address that it refused, when there is another one
  // and the person did not ask for this one. After that, one that does not
  // answer is no reason to stop either.
  private othersAfter(place: Home, address: Address, error: unknown) {
    const { home, only, addresses = [], except = [] } = place;
    const goesOn =
      wantsAnotherAddress(errorCode(error)) ||
      (this.refusal && error instanceof Error && mayPass(error));
    if (only || !goesOn) return;
    if (addresses.every((other) => other === address)) return;
    return { home, except: [...except, address] };
  }

  // Whether it makes sense to try again.
  private async askForSetup(home: string, issue: SetupIssue) {
    const { signal } = this.controller;
    this.setUp = true;
    const next = await this.ask(
      "offer",
      offerSetup(home, issue, () => !signal.aborted),
    );
    if (next === "wait") {
      this.wait = waitForSpook(home, issue, signal, () => this.cancel());
      this.notice = this.wait.notice;
      // What happens from here on, the person does there.
      this.setUp = false;
    }
    return !!next;
  }

  private async ask<T>(question: typeof this.question, answer: Promise<T>) {
    this.question = question;
    try {
      return await answer;
    } finally {
      this.question = undefined;
    }
  }

  private async renewToken(home: string, address: Address) {
    const { signal } = this.controller;
    const renewed = this.login
      ? await this.login.renew?.(signal)
      : await renewSignIn(this.tools.host, home, signal, address);
    return partsOf(renewed).token;
  }

  private async keep(remote: Remote) {
    const { login } = this;
    if (!this.arrived) return;
    this.login = undefined;
    if (login && !(await this.saveLogin(remote, login))) return;
    await this.steps.saved(remote);
    if (this.arrived) return remote;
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
    if (signal.aborted) return;
    // Something else is the matter now, and no longer that Spook does not run.
    if (place) steps.unready();
    if (code === "account_cancelled") return;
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
    if (place && !this.setUp && worthAnotherTry(error))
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
