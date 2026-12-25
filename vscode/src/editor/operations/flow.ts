import { t } from "../../i18n.ts";
import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { errorCode } from "../../protocol/values.ts";
import {
  checkCancelled,
  checkPassed,
  checkStarted,
  failure,
  homeChanged,
  noHome,
  noReloads,
  reloadConfirmation,
  reloadDone,
  reloadStarted,
  restartConfirmation,
  restartOutcome,
  restartReturning,
  restartStarted,
  restartWaiting,
  type Confirmation,
  type Notice,
  type Operation,
} from "./messages.ts";
import { waitForRestart } from "./reconnection.ts";
import { serviceOf, together, type ReloadTarget } from "./reloads.ts";
import {
  checkConfiguration,
  reload,
  reloadsOffered,
  restart,
} from "./services.ts";

export interface Progress {
  signal: AbortSignal;
  update(message: string): void;
}

export type ReloadChoice = { target: ReloadTarget; current?: () => boolean };

export interface Interaction {
  unsavedEditors(): number;
  pickReload(
    remote: Remote,
    targets: ReloadTarget[],
  ): Promise<ReloadChoice | undefined>;
  confirm(confirmation: Confirmation): Promise<boolean>;
  progress<T>(
    title: string,
    task: (progress: Progress) => Promise<T>,
    options?: { cancellable: boolean },
  ): Promise<T>;
  notify(notice: Notice, diagnosticsFor?: Remote): void;
  // Called when a reload starts. The answer says whether Home Assistant read
  // the files, or may have done so before the connection dropped.
  reloading?(target: ReloadTarget): (read: boolean) => void;
  // Called when a restart was asked for. Without an answer, only a connection
  // that drops says that it happens.
  restarting?(accepted: boolean): void;
}

export interface Clock {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    }),
};

// A reason to stop that is not a failure of Home Assistant.
class Stopped extends Error {}

// The answer to a call can get lost while the call itself still happens.
function answerLost(error: unknown) {
  const code = errorCode(error);
  return code === "disconnected" || code === "timeout";
}

// Home Assistant cannot take back a call it already received. Cancelling ends
// the waiting, not the work. False when the person stopped waiting.
function answered(signal: AbortSignal, call: Promise<unknown>) {
  const cancelled = new Promise<boolean>((resolve) => {
    if (signal.aborted) resolve(false);
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });

  return Promise.race([call.then(() => true), cancelled]);
}

export function createOperations(
  current: () => Remote | undefined,
  ui: Interaction,
  clock: Clock = realClock,
  away: () => Away | undefined = () => undefined,
) {
  // Run an operation against the home that is selected right now, and turn
  // whatever goes wrong into one message.
  async function operate(
    operation: Operation,
    body: (remote: Remote) => Promise<void>,
  ) {
    const remote = current();
    if (!remote) {
      ui.notify({ level: "warning", message: noHome() });
      return;
    }

    try {
      await body(remote);
    } catch (error) {
      ui.notify(
        error instanceof Stopped
          ? { level: "warning", message: error.message }
          : failure(operation, error, remote),
        operation === "check" &&
          ["error", "invalid_config"].includes(errorCode(error) ?? "")
          ? remote
          : undefined,
      );
    }
  }

  // Every mutation checks this after each wait on the person. The selected
  // home can change while a picker or a dialog is open.
  function sameHome(remote: Remote) {
    if (current() !== remote) throw new Stopped(homeChanged());
  }

  async function confirmed(remote: Remote, confirmation: Confirmation) {
    sameHome(remote);
    if (!(await ui.confirm(confirmation))) return false;

    sameHome(remote);
    return true;
  }

  function checkServerConfig() {
    return operate("check", async (remote) => {
      const unsaved = ui.unsavedEditors();
      const finished = await ui.progress(checkStarted(remote), ({ signal }) =>
        answered(signal, checkConfiguration(remote)),
      );
      ui.notify(
        finished ? checkPassed(remote, unsaved) : checkCancelled(remote),
      );
    });
  }

  // An answer that got lost counts as a reload that happened, so nobody is
  // offered the same one again because of it.
  async function run(remote: Remote, target: ReloadTarget) {
    const finished = ui.reloading?.(target);
    try {
      await reload(remote, target);
      finished?.(true);
    } catch (error) {
      finished?.(answerLost(error));
      throw error;
    }
  }

  // The reloads for files that somebody saved, after one confirmation.
  function reloadServices(services: string[]) {
    return operate("reload", async (remote) => {
      const offered = await reloadsOffered(remote);
      sameHome(remote);
      const targets = offered.filter((target) =>
        services.includes(serviceOf(target)),
      );
      if (targets.length < services.length)
        throw Object.assign(new Error(), { code: "not_found" });

      const all = together(targets);
      if (!(await confirmed(remote, reloadConfirmation(remote, all)))) return;

      await ui.progress(
        reloadStarted(remote, all),
        async () => {
          for (const target of targets) await run(remote, target);
        },
        { cancellable: false },
      );
      ui.notify(reloadDone(remote, all));
    });
  }

  function reloadHome() {
    return operate("reload", async (remote) => {
      const targets = await reloadsOffered(remote);
      sameHome(remote);
      if (!targets.length) {
        ui.notify({ level: "info", message: noReloads(remote) });
        return;
      }

      const choice = await ui.pickReload(remote, targets);
      if (!choice) return;
      const { target, current: stillRelevant } = choice;
      function checkChoice() {
        sameHome(remote);
        if (stillRelevant && !stillRelevant())
          throw new Stopped(
            t("The linked YAML changed. Choose what to reload again."),
          );
      }
      checkChoice();
      if (!(await confirmed(remote, reloadConfirmation(remote, target))))
        return;

      // Cancel would suggest that a reload can be taken back. It is usually
      // over in a moment, so there is no waiting to stop either.
      await ui.progress(
        reloadStarted(remote, target),
        async () => {
          checkChoice();
          await run(remote, target);
        },
        { cancellable: false },
      );
      ui.notify(reloadDone(remote, target));
    });
  }

  function restartHome() {
    return operate("restart", async (remote) => {
      const confirmation = restartConfirmation(remote, ui.unsavedEditors());
      if (!(await confirmed(remote, confirmation))) return;

      const { outcome, acknowledged } = await ui.progress(
        restartStarted(remote),
        async ({ signal, update }) => {
          sameHome(remote);
          let acknowledged = true;
          try {
            const accepted = await answered(signal, restart(remote));
            ui.restarting?.(accepted);
            if (!accepted)
              return { outcome: "cancelled" as const, acknowledged: false };
          } catch (error) {
            // Anything else means Home Assistant refused and kept running.
            if (!answerLost(error)) throw error;
            acknowledged = false;
            ui.restarting?.(false);
          }

          update(restartWaiting(remote, acknowledged));
          const outcome = await waitForRestart({
            original: remote,
            current,
            away,
            waiting(lost, live) {
              const message = restartReturning(remote, lost, live);
              if (message) update(message);
            },
            signal,
            ...clock,
          });
          return { outcome, acknowledged };
        },
      );
      ui.notify(restartOutcome(outcome, remote, acknowledged));
    });
  }

  return { checkServerConfig, reloadHome, reloadServices, restartHome };
}
