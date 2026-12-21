import { t } from "../i18n.ts";
import { SetupRequired } from "../protocol/setup.ts";
import { homeURL, plainLAN, type Home } from "./home.ts";
import type { Remote } from "./session.ts";

export function resumable(address?: string) {
  if (!address) return;
  try {
    const home = homeURL(address);
    if (!plainLAN(new URL(home))) return home;
  } catch {
    // Invalid workspace state is never a reason to prompt for credentials.
  }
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

export class Reconnect {
  private active?: AbortController;
  private attempts: number[] = [];
  private readonly wait: typeof delay;

  constructor(wait = delay) {
    this.wait = wait;
  }

  cancel() {
    this.active?.abort();
    this.active = undefined;
    this.attempts = [];
  }

  async run(
    startup: boolean,
    open: (signal: AbortSignal) => Promise<Remote | undefined>,
    report?: (error: Error, signal: AbortSignal) => void | Promise<void>,
  ) {
    this.active?.abort();
    const controller = new AbortController();
    this.active = controller;
    const { signal } = controller;
    // Include short-lived successes in the budget to bound flapping connections.
    for (const ms of [startup ? 0 : 1000, 2000, 4000, 8000, 16000, 30000]) {
      this.attempts = this.attempts.filter((time) => Date.now() - time < 90000);
      if (this.attempts.length >= 6) return;
      if (ms) await this.wait(ms, signal);
      if (signal.aborted) return;
      this.attempts.push(Date.now());
      try {
        return await open(signal);
      } catch (error) {
        if (signal.aborted || !(error instanceof Error)) return;
        if (error instanceof SetupRequired) {
          if (error.starting && this.attempts.length < 6) continue;
          if (error.issue !== "missing") await report?.(error, signal);
          return;
        }
        const code = "code" in error ? error.code : undefined;
        if (
          code === "client_too_old" ||
          code === "server_too_old" ||
          code === "home_assistant_too_old" ||
          code === "account_changed" ||
          code === "auth_invalid" ||
          code === "unauthorized"
        ) {
          await report?.(error, signal);
          return;
        }
        if (
          code !== "disconnected" &&
          code !== "timeout" &&
          error.name !== "TimeoutError"
        )
          return;
      }
    }
  }
}
