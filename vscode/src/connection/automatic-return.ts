import { takingItsTime } from "../editor/taking-its-time.ts";
import { SetupRequired } from "../protocol/setup.ts";
import { errorCode } from "../protocol/values.ts";
import type { Away } from "./away.ts";
import { tellNotBack, worthTelling } from "./failure-notice.ts";
import type { GetPast } from "./host.ts";
import { endsSignIn, mayBeAnotherHome } from "./reasons.ts";
import { Reconnect } from "./reconnect.ts";
import type { Remote } from "./session.ts";

type Steps = {
  open(home: string, signal: AbortSignal): Promise<Remote | undefined>;
  // The home is not back yet, and another try follows.
  waiting(state: Away["state"]): void;
  // The window still wants this home, and does not have it.
  wanted(home: string): boolean;
  // Asks what it takes to connect.
  connect(home: string): unknown;
  getPast?: GetPast;
  signInEnded(home: string, certain: boolean): void;
  // No other try follows. There is no error when nothing could be tried.
  stopped(error?: Error): void;
};

// Every request to try again before the home answered gets the same answer.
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

function waitingState(error: Error, unanswered: boolean): Away["state"] {
  if (error instanceof SetupRequired) return "starting";
  return unanswered ? "unanswered" : "reconnecting";
}

// Goes back to a home without asking anything: at the start, and after a drop.
// It tries until the home is there, or until trying makes no sense any more.
export class AutomaticReturn {
  // Ends with the retry, or once waiting for the home stops making sense.
  patience?: Promise<Remote | undefined>;
  private restoring?: Promise<Remote | undefined>;
  private readonly steps: Steps;
  private readonly reconnect = new Reconnect();
  private readonly triedAgain = sharedTry();

  constructor(steps: Steps) {
    this.steps = steps;
  }

  get busy() {
    return !!this.restoring;
  }

  start(home: string, startup: boolean) {
    const { steps, triedAgain } = this;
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
        () => !signal.aborted && steps.wanted(home),
        () => steps.connect(home),
        steps.getPast,
      );

    const restore = this.reconnect
      .run(startup, (signal) => steps.open(home, signal), {
        failed(error, unanswered, signal) {
          triedAgain.answered();
          steps.waiting(waitingState(error, unanswered));
          if (!unanswered) return;
          stopWaiting();

          // Home Assistant answers before Spook does, so both can still pass.
          const explains =
            error instanceof SetupRequired || errorCode(error) === "unproven";
          if (!explains || explained) return;
          explained = true;
          void tell(error, signal);
        },
        async stopped(error, signal) {
          ended = { error };
          const code = errorCode(error);
          if (endsSignIn(code))
            steps.signInEnded(home, !mayBeAnotherHome(code));
          // A window that starts keeps quiet about a home that waits for the
          // person. One that had it on the screen says why it is gone.
          const waits = code === "by_hand" && !startup;
          if (error && (waits || worthTelling(error)))
            await tell(error, signal);
        },
      })
      .finally(() => {
        triedAgain.answered(ended?.error);
        if (this.restoring !== restore) return;
        this.restoring = undefined;
        // It would hold on to the first connection for as long as VS Code runs.
        this.patience = undefined;
        if (ended) steps.stopped(ended.error);
      });
    this.restoring = restore;
    this.patience = Promise.race([restore, waited]);
    return this.patience;
  }

  cancel() {
    this.reconnect.cancel();
  }

  // Not when the last try was only just now.
  skipPause(rest?: number) {
    this.reconnect.tryNow(rest);
  }

  // Waits for the answer of the home, or for the error that ended the retry.
  tryNow() {
    this.skipPause();
    return this.triedAgain.next();
  }
}
