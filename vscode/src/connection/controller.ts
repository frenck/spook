import { commands, type ExtensionContext, window, workspace } from "vscode";

import { setContext } from "../context-key.ts";
import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";
import { t } from "../i18n.ts";
import { note } from "../log.ts";
import { errorCode } from "../protocol/values.ts";
import { ConnectionAttempt, type Selection } from "./attempt.ts";
import { AutomaticReturn } from "./automatic-return.ts";
import type { Away } from "./away.ts";
import { notInstalled } from "./failure-notice.ts";
import type { Home } from "./home.ts";
import { knowConnectedHome } from "./home-name.ts";
import type { ConnectionHost, PendingLogin } from "./host.ts";
import { asking } from "./open-questions.ts";
import { type ConnectionTools, openSaved } from "./opening.ts";
import { endsSignIn, saysGoodbye } from "./reasons.ts";
import {
  allowPlainHTTP,
  connectLinkedHome,
  plainHome,
  resumable,
} from "./reconnect.ts";
import { offerRename } from "./rename-prompt.ts";
import { isStarting, type Remote, Session } from "./session.ts";
import { startupHome } from "./startup.ts";

export type {
  Access,
  ConnectionHost,
  PendingLogin,
  SavedSignOut,
} from "./host.ts";

// A connection that ended by itself, and why.
type Lost = { remote: Remote; reason: string };

// Neither a remote nor an away means there is no home, or a goodbye. The same
// remote again means that it finished starting.
type Display = (remote?: Remote, away?: Away) => void;

type Options = {
  guard?: ConstructorParameters<typeof Session>[1];
  // Home Assistant revoked or refused a sign-in, so it was not signed out here.
  // It is not certain when another home may have done that.
  signInEnded?: (home: string, certain: boolean) => void;
};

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

// The one connection of this window. A person asks for it (`select`), or it
// comes back by itself (`resume`): at the start, and after a drop. Only one of
// the two runs at a time, and a person who asks goes first.
export class ConnectionController {
  readonly session: Session;
  private readonly host: ConnectionHost;
  private readonly tools: ConnectionTools;
  private readonly folder?: HomeWorkspace;
  private readonly display: Display;
  private readonly signInEnded: (home: string, certain: boolean) => void;
  private readonly atStart: ReturnType<typeof startupHome>;
  private readonly comingBack: AutomaticReturn;
  private disposed = false;

  // The home to come back to. It stays after a drop, until the person connects
  // to another one or disconnects.
  private target?: string;
  // The home that dropped without a goodbye, until it is back.
  private away?: Away;

  // From the moment a person asks for a home, until it is there or not.
  private attempt?: ConnectionAttempt;
  private pending?: Promise<Remote | undefined>;

  // A pasted token is never saved. A login that could not be saved is kept
  // until its connection ends, as Home Assistant closes a revoked one.
  private unsaved?: { remote: Remote; login?: PendingLogin };
  // The last connection that dropped was one of those.
  private unremembered = false;

  // The rest of the extension asks about the startup while it registers, which
  // is before anything here has started.
  private started!: () => void;
  private readonly hasStarted = new Promise<void>((resolve) => {
    this.started = resolve;
  });

  constructor(
    context: ExtensionContext,
    host: ConnectionHost,
    folder: HomeWorkspace | undefined,
    display: Display,
    { guard, signInEnded = () => {} }: Options,
  ) {
    this.host = host;
    this.folder = folder;
    this.display = display;
    this.signInEnded = signInEnded;
    this.session = new Session(
      (remote, lost) => this.sessionChanged(remote, lost),
      guard,
    );
    this.tools = { context, host, session: this.session };
    this.comingBack = new AutomaticReturn({
      open: (home, signal) => openSaved(this.tools, home, signal),
      waiting: (state) => this.updateAway({ state }),
      wanted: (home) =>
        !this.disposed && this.target === home && !this.session.current,
      connect: (home) => this.select({ home }),
      getPast: host.getPast,
      signInEnded,
      stopped: (error) => this.stoppedComingBack(error),
    });
    this.atStart = startupHome(context, host, folder, {
      busy: () =>
        this.disposed ||
        !!this.session.current ||
        !!this.pending ||
        this.comingBack.busy,
      goBack: (home) => {
        this.target = home;
        void setContext("spook.canReconnect", true);
        return this.resume(home, true);
      },
      connect: () => this.select(),
    });
  }

  start = () => {
    this.atStart.start();
    this.started();
  };

  // What the start of this window ends with. A home that takes too long to come
  // back is not waited for.
  startup = async () => {
    await this.hasStarted;
    if (this.comingBack.busy) return this.comingBack.patience;
    return this.pending ?? this.atStart.looking();
  };

  disconnected = () =>
    !this.disposed &&
    !this.session.current &&
    !this.away &&
    !this.pending &&
    !this.atStart.looking();

  select = (requested?: Home, selection: Selection = {}) => {
    if (this.disposed) return Promise.resolve(undefined);
    if (this.pending) {
      const same = !requested || requested.home === this.attempt?.home;
      return same ? this.pending : Promise.resolve(undefined);
    }

    const attempt = new ConnectionAttempt(this.tools, this.folder, selection, {
      notSaved: (remote, login) => {
        this.unsaved = { remote, login };
      },
      saved: (remote) => this.recallNetworkChoice(remote),
      signInEnded: this.signInEnded,
      connected: this.offer,
      idle: () => !this.pending && !this.disposed,
      again: this.select,
    });
    if (this.comingBack.busy) attempt.dropped = this.target;
    this.comingBack.cancel();
    this.atStart.cancel();
    this.attempt = attempt;
    this.pending = asking(attempt.run(requested)).finally(() => {
      this.attempt = undefined;
      this.pending = undefined;
      // The old socket can drop while the picker or sign-in is open, or have
      // been reconnecting already. Only retry if the selection left that home
      // active but offline.
      const { dropped } = attempt;
      if (
        dropped &&
        !this.disposed &&
        !this.session.current &&
        this.target === dropped
      )
        void this.resume(dropped, false);
    });
    return this.pending;
  };

  // What a home still has to ask a person who just connected to it.
  offer = (remote: Remote) => {
    const current = () => this.session.current === remote;
    void offerRename(remote.home, this.host, current);
    this.host.connected?.(remote, current);
  };

  disconnect = (home?: string) => {
    const { attempt, session } = this;
    // Connecting again reads this from the saved sign-in, if that still exists.
    if (home) allowPlainHTTP(home, false);
    if (home && home !== this.target && session.current?.home !== home) {
      if (home === attempt?.home) attempt.cancel();
      return;
    }

    this.comingBack.cancel();
    if (home && attempt && attempt.home !== home) {
      // Signing out can finish while another home is being chosen or connected.
      this.rememberHome();
      if (this.away) this.goodbye();
      return session.disconnect(home, true);
    }
    attempt?.cancel();
    this.rememberHome();
    return session.disconnect();
  };

  // The home of a folder, and no other.
  linked = async (home: string) => {
    if (this.disposed || !workspace.isTrusted) return;
    return connectLinkedHome(home, {
      pinned: this.folder?.home,
      desktop: this.host.desktop,
      current: this.session.current,
      pending: this.pending,
      selectedHome: this.attempt?.home,
      select: (requested) => this.select(requested, { exact: true }),
    });
  };

  // Another account at the same address is another person's home.
  forget = (home: string) => {
    if (this.away?.home === home) this.goodbye();
  };

  tryAgain = async () => {
    if (this.pending || this.disposed) return;
    // Without trust only signing in again works, never a saved sign-in.
    if (this.comingBack.busy && (!this.host.desktop || workspace.isTrusted)) {
      this.updateAway({
        state: this.away?.state ?? "reconnecting",
        trying: true,
      });
      const ended = await this.comingBack.tryNow();
      // The retry itself says nothing about this, but here a person asked.
      if (!notInstalled(ended)) return;
      if (this.session.current || this.pending || this.disposed) return;
    }

    const home = this.session.current?.home ?? this.away?.home ?? this.target;
    if (home) await this.select({ home });
    else
      void window.showInformationMessage(
        t("Connect to a home before reconnecting."),
      );
  };

  // The home may be back, now that a person looks at this window again.
  lookAgain() {
    this.comingBack.skipPause(2000);
  }

  dispose() {
    this.disposed = true;
    this.atStart.cancel();
    this.comingBack.cancel();
    this.attempt?.cancel();
    void this.session.disconnect();
  }

  private sessionChanged(remote?: Remote, lost?: Lost) {
    const { attempt } = this;
    this.unremembered = !!lost && this.unsaved?.remote === lost.remote;
    if (this.unsaved && this.unsaved.remote !== remote) {
      this.unsaved.login?.discard();
      this.unsaved = undefined;
    }
    if (this.disposed) return;

    if (remote) knowConnectedHome(remote);
    if (lost) note("lost", { reason: lost.reason });
    if (lost && endsSignIn(lost.reason))
      this.signInEnded(lost.remote.home, true);
    // Publish the reconnect target before the old debugger finishes detaching.
    if (remote && attempt && !attempt.cancelled) this.rememberHome(remote.home);

    this.away = undefined;
    if (lost && !saysGoodbye(lost.reason)) {
      this.dropped(lost);
      return;
    }

    // Letting go of the home before this one can still take a moment.
    if (remote) attempt?.hideNotice();
    this.display(remote);
    if (remote?.starting)
      void followStart(
        remote,
        () => this.session.current === remote && !this.disposed,
        this.display,
      );
  }

  private dropped({ remote: { home, name, client }, reason }: Lost) {
    const retries =
      (reason === "disconnected" || reason === "timeout") &&
      this.canResume(home);
    this.away = {
      home,
      name,
      since: client.lastReceived?.() ?? Date.now(),
      state: retries ? "reconnecting" : "stopped",
    };
    this.display(undefined, this.away);
    if (!retries) return;
    if (this.attempt) this.attempt.dropped = home;
    else void this.resume(home, false);
  }

  private canResume(home: string) {
    return (
      !!resumable(home) &&
      home === this.target &&
      (!!this.host.socket || typeof WebSocket !== "undefined")
    );
  }

  private resume(home: string, startup: boolean) {
    if (!this.canResume(home)) return;
    if (this.away?.state !== "reconnecting") {
      this.away = {
        home,
        ...this.away,
        state: "reconnecting",
        trying: false,
      };
      this.display(undefined, this.away);
    }
    return this.comingBack.start(home, startup);
  }

  private stoppedComingBack(error?: Error) {
    if (this.session.current || this.disposed) return;
    const forgotten = error
      ? saysGoodbye(errorCode(error))
      : !this.unremembered;
    if (forgotten || this.away?.since === undefined) this.goodbye();
    else this.updateAway({ state: "stopped" });
  }

  private updateAway(change: Pick<Away, "state" | "trying">) {
    const { away } = this;
    if (!away || this.disposed) return;
    if (away.state === change.state && !away.trying === !change.trying) return;
    this.away = { ...away, trying: false, ...change };
    this.display(undefined, this.away);
  }

  // Everything that was kept for this home goes at once.
  private goodbye() {
    this.away = undefined;
    this.display();
  }

  private rememberHome(home?: string) {
    this.target = home;
    void setContext("spook.canReconnect", !!home);
    this.atStart.remember(home);
  }

  // Only known once the sign-in is saved, as the choice is kept with it.
  private async recallNetworkChoice(remote: Remote) {
    const { home } = remote;
    if (!plainHome(home) || !this.host.mayResume) return;
    const allows = await this.host.mayResume(home).catch(() => false);
    allowPlainHTTP(home, allows);
    if (allows && this.session.current === remote) this.rememberHome(home);
  }
}

export function connectionController(
  context: ExtensionContext,
  host: ConnectionHost,
  folder: HomeWorkspace | undefined,
  display: Display,
  options: Options = {},
) {
  const controller = new ConnectionController(
    context,
    host,
    folder,
    display,
    options,
  );
  context.subscriptions.push(
    controller,
    commands.registerCommand("spook.reconnect", controller.tryAgain),
    commands.registerCommand("spook.tryAgain", controller.tryAgain),
    window.onDidChangeWindowState(({ focused }) => {
      if (focused) controller.lookAgain();
    }),
  );
  return controller;
}
