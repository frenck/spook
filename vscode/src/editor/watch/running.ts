import type { EditorClient } from "../../protocol/client.ts";
import { errorCode } from "../../protocol/values.ts";
import type { Answer } from "../templates/answer.ts";
import { followTemplate, rest } from "../templates/follow.ts";
import { watchResult } from "./result.ts";

export type Running = {
  template: string;
  result?: ReturnType<typeof watchResult>;
  // This result is from before a lost connection.
  past?: boolean;
  // Why this one runs once a minute, and when it last did.
  heavy?: "slow" | "everything";
  ran?: number;
  stop?: () => void;
};

// How long the next one waits for one that has no answer yet.
const patience = 500;

// A full list must not start all at once, and a template that never ends must
// not hold up the others.
function inTurns() {
  const waiting: (() => Promise<void>)[] = [];
  let busy = false;

  function next() {
    const job = waiting.shift();
    busy = !!job;
    if (!job) return;

    let passed = false;
    function pass() {
      if (passed) return;
      passed = true;
      clearTimeout(timer);
      next();
    }
    const timer = setTimeout(pass, patience);
    void job().then(pass, pass);
  }

  return (job: () => Promise<void>) => {
    waiting.push(job);
    if (!busy) next();
  };
}

function heaviness(answer: Answer, long: boolean): Running["heavy"] {
  if (long) return "slow";
  // Home Assistant itself runs these once a minute at most.
  if ("result" in answer && answer.listeners?.all) return "everything";
}

function lost(answer: Answer) {
  return "refused" in answer && errorCode(answer.refused) === "disconnected";
}

export function templateRunner(changed: () => void) {
  const takeTurn = inTurns();

  function start(row: Running, client: Pick<EditorClient, "subscribe">) {
    if (row.stop) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let end: (() => void) | undefined;

    row.stop = () => {
      over = true;
      clearTimeout(timer);
      end?.();
      row.stop = undefined;
    };

    function receive(answer: Answer, long: boolean) {
      // A lost connection says nothing about the template.
      if (over || lost(answer)) return;
      row.heavy = heaviness(answer, long);
      row.result = watchResult(answer);
      row.past = false;
      row.ran = Date.now();
      if (long) again(rest);
      changed();
    }

    function again(delay: number) {
      clearTimeout(timer);
      timer = setTimeout(run, delay);
    }

    function run() {
      takeTurn(async () => {
        if (over) return;
        row.ran = Date.now();
        const following = followTemplate(client, row.template, receive);
        end = following.end;
        await following.settled;
      });
    }

    // Closing the list and opening it again is no reason to run a heavy one
    // more often. Its last result is still the one of this minute.
    const wait = row.heavy ? (row.ran ?? 0) + rest - Date.now() : 0;
    if (wait > 0) return again(wait);
    if (!row.past) row.result = undefined;
    run();
  }

  // The list is closed. A result from before a lost connection stays, because
  // its row says how old it is.
  function halt(row: Running) {
    row.stop?.();
    if (!row.heavy && !row.past) row.result = undefined;
  }

  function lose(row: Running) {
    row.stop?.();
    row.past = !!row.result;
  }

  // Starting it again is a new start.
  function forget(row: Running) {
    row.stop?.();
    row.result = row.heavy = row.ran = undefined;
    row.past = false;
  }

  return { start, halt, lose, forget };
}
