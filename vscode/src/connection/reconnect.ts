import { t } from "../i18n.ts";
import { SetupRequired } from "../protocol/setup.ts";
import { networkMayPass } from "./diagnosis.ts";
import { homeURL, plainLAN, type Home } from "./home.ts";
import type { Remote } from "./session.ts";

// Homes known by an address on plain HTTP that can still connect by themselves.
// Why is kept with the sign-in, so this only holds what was read from there.
const allowed = new Set<string>();

export function allowPlainHTTP(home: string, allow: boolean) {
  if (allow) allowed.add(home);
  else allowed.delete(home);
}

function savedAddress(address?: string) {
  if (!address) return;
  try {
    return homeURL(address);
  } catch {
    // Invalid workspace state is never a reason to prompt for credentials.
  }
}

export function resumable(address?: string) {
  const home = savedAddress(address);
  if (home && (!plainLAN(new URL(home)) || allowed.has(home))) return home;
}

// A home that can only connect by itself when somebody allowed it.
export function plainHome(address?: string) {
  const home = savedAddress(address);
  if (home && plainLAN(new URL(home))) return home;
}

// A folder link identifies one exact home, including any URL path prefix.
// Never accept the result of a picker or sign-in for another folder.
export async function connectLinkedHome(
  home: string,
  connection: {
    pinned?: string;
    desktop: boolean;
    current?: Remote;
    pending?: Promise<Remote | undefined>;
    selectedHome?: string;
    select: (requested: Home) => Promise<Remote | undefined>;
  },
) {
  const { pinned, desktop, current, pending, selectedHome, select } =
    connection;
  if (homeURL(home) !== home)
    throw new Error(
      t("Link this folder again to confirm its Home Assistant address."),
    );
  if (!desktop && plainLAN(new URL(home)))
    throw new Error(t("Use HTTPS or a loopback address in the web editor."));
  if (pinned && pinned !== home)
    throw new Error(
      t(
        "This workspace belongs to a different home. Open the configuration in another window.",
      ),
    );
  if (pending && selectedHome !== home)
    throw new Error(
      t("Finish or cancel the current Home Assistant sign-in first."),
    );
  if (!pending && current?.home === home) return current;
  const remote = await (pending ?? select({ home }));
  if (remote?.home === home) return remote;
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

const pauses = [1000, 2000, 4000, 8000, 16000, 30000, 60000];

// A connection that lasted this long was a good one.
const lasting = 90_000;
const unansweredAfter = 60_000;

type Watcher = {
  // Every failure that is worth another try, and whether it has been a while.
  failed?(error: Error, unanswered: boolean, signal: AbortSignal): void;
  // The retry ended by itself. There is no error when nothing could be tried.
  stopped?(error: Error | undefined, signal: AbortSignal): void | Promise<void>;
};

// Only a home that is down or still starting can come back by itself.
function mayPass(error: Error) {
  if (error instanceof SetupRequired) return error.starting;
  const code = "code" in error ? error.code : undefined;
  return (
    code === "disconnected" ||
    code === "timeout" ||
    code === "unproven" ||
    networkMayPass(error)
  );
}

export class Reconnect {
  private active?: AbortController;
  private pausing?: AbortController;
  private step = 0;
  private opened?: number;
  private tried = 0;
  private dropsQuickly = false;
  private readonly wait: typeof delay;

  constructor(wait = delay) {
    this.wait = wait;
  }

  cancel() {
    this.active?.abort();
    this.active = undefined;
    this.step = 0;
    this.opened = undefined;
  }

  // Somebody is looking, so skip the pause. A home that did not answer for
  // hours may be back, so start with short pauses again. One that keeps
  // dropping keeps its long pauses, or every look would start a new storm.
  tryNow(rest = 0) {
    if (!this.pausing || Date.now() - this.tried < rest) return;
    if (!this.dropsQuickly) this.step = Math.min(this.step, 1);
    this.pausing.abort();
  }

  private async pause(signal: AbortSignal) {
    const ms = pauses[Math.min(this.step++, pauses.length - 1)];
    const pausing = new AbortController();
    this.pausing = pausing;
    await this.wait(ms, AbortSignal.any([signal, pausing.signal]));
    if (this.pausing === pausing) this.pausing = undefined;
  }

  async run(
    startup: boolean,
    open: (signal: AbortSignal) => Promise<Remote | undefined>,
    { failed, stopped }: Watcher = {},
  ) {
    this.active?.abort();
    const controller = new AbortController();
    this.active = controller;
    const { signal } = controller;
    const began = Date.now();

    // The pauses keep growing over connections that drop right away.
    this.dropsQuickly =
      this.opened !== undefined && began - this.opened < lasting;
    if (!this.dropsQuickly) this.step = 0;
    this.opened = undefined;

    for (let first = startup; ; first = false) {
      if (!first) await this.pause(signal);
      if (signal.aborted) return;
      this.tried = Date.now();
      try {
        const remote = await open(signal);
        if (remote) this.opened = Date.now();
        else if (!signal.aborted) await stopped?.(undefined, signal);
        return remote;
      } catch (error) {
        if (signal.aborted) return;
        const failure = error instanceof Error ? error : new Error();
        if (!mayPass(failure)) {
          await stopped?.(failure, signal);
          return;
        }
        const waited = Date.now() - began;
        failed?.(failure, waited >= unansweredAfter, signal);
      }
    }
  }
}
