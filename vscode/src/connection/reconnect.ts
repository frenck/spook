import { SetupRequired } from "../protocol/setup.ts";
import { homeURL, plainLAN } from "./home.ts";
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
        if (error instanceof SetupRequired && error.starting) continue;
        const code = "code" in error ? error.code : undefined;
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
