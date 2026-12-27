import { t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { type Answer, limit, type Listeners } from "../templates/answer.ts";
import { followTemplate, rest, slow } from "../templates/follow.ts";

type Question = {
  text: string;
  variables: Record<string, unknown>;
};

type Good = {
  question: Question;
  result: unknown;
  listeners?: Listeners;
  at: number;
};

type Mistake = {
  question: Question;
  message: string;
  // Home Assistant says what is wrong with the template, instead of Spook
  // saying why there is no answer.
  template?: true;
  // This name has no value here. It can be one that only exists during a run.
  missing?: string;
};

type Client = Pick<EditorClient, "subscribe">;

// How long the typing has to stop. A template that takes long gets more
// time, so it is not asked for every word.
const pause = 500;
const longPause = 2000;

const isMissing = /^UndefinedError: '([^']+)' is undefined$/;

// Why Home Assistant gave no result, after so many milliseconds.
function refusal(
  code: string | undefined,
  message: string | undefined,
  waited: number,
) {
  if (code === "unauthorized" && message) return message;
  if (code === "timeout")
    return t("Home Assistant did not return a result in time.");
  if (waited >= limit * 1000 - 100)
    return t(
      "Home Assistant stopped this template, because it was not done after {0} seconds.",
      limit,
    );
  return t(
    "Home Assistant could not render this template. Check its syntax and your connection.",
  );
}

// The result of one text, for as long as its page is in view. There is never
// more than one subscription: the next one waits for the last one to end, also
// when Home Assistant is still busy with it.
export function liveResult(changed: () => void) {
  let client: Client | undefined;
  let question: Question | undefined;
  let watched = false;
  let keeps = true;

  let good: Good | undefined;
  let mistake: Mistake | undefined;
  // The page says that this one is on its way. A rerun by the clock is quiet.
  let asking = false;
  let took: number | undefined;

  let turn = 0;
  let busy: Promise<void> = Promise.resolve();
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function end() {
    turn++;
    clearTimeout(timer);
    timer = undefined;
    stop?.();
    stop = undefined;
    asking = false;
  }

  function plan(delay: number, quietly = false) {
    clearTimeout(timer);
    timer = setTimeout(() => run(quietly), delay);
  }

  function run(quietly = false) {
    end();
    if (!client || !watched || !question?.text.trim()) return changed();
    const mine = turn;
    asking = !quietly;
    changed();
    busy = busy
      .then(async () => {
        if (mine === turn) await listen(mine);
      })
      // Whatever went wrong with this one, the next one still runs.
      .catch(() => {
        if (mine === turn) asking = false;
      });
  }

  async function listen(mine: number) {
    if (!client || !question) return;
    const asked = question;
    const started = Date.now();
    let first = true;
    // An answer can come before there is anything to stop.
    let over = false;

    function receive(answer: Answer, long: boolean) {
      if (mine !== turn || over) return;
      if ("refused" in answer)
        return refused(answer.refused, asked, Date.now() - started);

      if ("error" in answer)
        mistake = {
          question: asked,
          message: answer.error,
          template: true,
          missing: isMissing.exec(answer.error)?.[1],
        };
      else {
        good = { question: asked, ...answer, at: Date.now() };
        mistake = undefined;
      }

      // What comes later comes because the home changed.
      if (first) took = Date.now() - started;
      first = false;
      if (long || !keeps) {
        over = true;
        stop?.();
        stop = undefined;
      }
      if (long && keeps) plan(rest, true);
      asking = false;
      changed();
    }

    const following = followTemplate(
      client,
      asked.text,
      receive,
      asked.variables,
    );
    if (over) following.end();
    else stop = following.end;
    await following.settled;
  }

  function refused(error: unknown, asked: Question, waited: number) {
    asking = false;
    const { code, message } = error as { code?: string; message?: string };
    // A lost connection says nothing about the template.
    if (code !== "disconnected")
      mistake = {
        question: asked,
        message: refusal(code, message, waited),
      };
    changed();
  }

  const same = (a: Question, b?: Question) =>
    a.text === b?.text &&
    JSON.stringify(a.variables) === JSON.stringify(b.variables);

  return {
    get good() {
      return good;
    },
    get mistake() {
      return mistake;
    },
    get asking() {
      return asking;
    },
    get slow() {
      return took !== undefined && took >= slow;
    },
    // Whether the last answer is about the text as it is now.
    get answered() {
      return !!question && same(question, (mistake ?? good)?.question);
    },
    // Whether it goes on by itself from here.
    get live() {
      return !!stop;
    },

    // What to render from now on. An answer about older text never shows up as
    // the one of this text.
    ask(next: Question, soon = false) {
      if (same(next, question)) return;
      question = next;
      end();
      if (keeps || soon)
        plan(soon ? 0 : took && took >= slow ? longPause : pause);
      changed();
    },
    now: () => run(),
    connect(next: Client | undefined) {
      if (next === client) return;
      client = next;
      if (next && (keeps || !good)) run();
      else {
        end();
        changed();
      }
    },
    // A result out of view is not worth asking for.
    watch(visible: boolean) {
      if (visible === watched) return;
      watched = visible;
      if (!visible) return end();
      if (keeps || !good) run();
    },
    // Whether it may ask by itself.
    keep(next: boolean) {
      if (next === keeps) return;
      keeps = next;
      if (keeps) run();
      else {
        end();
        changed();
      }
    },
    clear() {
      end();
      good = mistake = undefined;
      question = took = undefined;
      changed();
    },
    dispose: end,
  };
}

export type LiveResult = ReturnType<typeof liveResult>;
