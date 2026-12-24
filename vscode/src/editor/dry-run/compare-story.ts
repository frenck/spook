import { listText, t } from "../../i18n.ts";
import { plain, type Speaker } from "../why/speaker.ts";
import type { Row } from "../why/story.ts";
import { placeOf, type Compared, type Difference, type Step } from "./facts.ts";
import type { Pretended } from "./step-words.ts";
import type { Where } from "./subject.ts";
import {
  endWords,
  wordsOf,
  type DryRunStory,
  type RunAnswer,
  type Spot,
} from "./story.ts";

type Config = Record<string, unknown>;
type Sides = { saved: Config; now: Config };

function nowText(where: Where, text: string) {
  switch (where) {
    case "draft":
      return t("Draft: {0}", text);
    case "file":
      return t("This file: {0}", text);
    case "suggestion":
      return t("Suggested change: {0}", text);
  }
}

// The two versions, with only what differs between them.
export function compareStory(
  answer: RunAnswer,
  configs: Sides,
  speak: Speaker,
  pretended: Pretended,
  where: Where,
): DryRunStory {
  const { compared, savedRun, run } = answer;
  if (!compared || !savedRun || compared.how === "not_compared") {
    const words = wordsOf(run, answer, configs.now, speak, pretended);
    return {
      result: t("Spook could not compare it with the saved version."),
      rows: [],
      notes:
        compared?.how === "not_compared"
          ? [plain(speak.say(words.reason(compared.why)))]
          : [],
    };
  }

  const saved = {
    run: savedRun,
    words: wordsOf(savedRun, answer, configs.saved, speak, pretended),
  };
  const now = {
    run,
    words: wordsOf(run, answer, configs.now, speak, pretended),
  };

  const inSaved = (text: string) => speak.say(t("Saved: {0}", text));
  const inNow = (text: string) => speak.say(nowText(where, text));

  const read = (text: string) => plain(speak.say(text));
  function step({ words }: typeof now, row: Step) {
    const { text, more } = words.step(row);
    return [text, ...more].join(" ");
  }
  // In a loop the same step is there once for each round.
  const every = ({ run }: typeof now, path: string) =>
    run.steps.filter((row) => row.path === path);
  function tell(side: typeof now, path: string, row: Step | undefined) {
    if (!row) return side.words.stepName(path);
    const text = step(side, row);
    return row.rounds && every(side, path).length > 1
      ? t("In round {0}: {1}", row.rounds.join("."), text)
      : text;
  }

  // The first round in which they are not the same, for a step in a loop.
  function both(inSavedRun: string, inThisRun: string) {
    const before = every(saved, inSavedRun);
    const after = every(now, inThisRun);
    const differs = before.findIndex(
      (row, index) =>
        after[index] &&
        read(step(saved, row)) !== read(step(now, after[index])),
    );
    const index = Math.max(differs, 0);
    return {
      before: tell(saved, inSavedRun, before[index]),
      after: tell(now, inThisRun, after[index]),
      same: differs === -1,
    };
  }

  // One of them does it, and the other one does not. Or not as often, when the
  // other one goes round fewer times.
  function only(side: typeof now, other: typeof now, path: string) {
    const rows = every(side, path);
    const known = new Set(other.run.steps.map((row) => read(step(other, row))));
    const alone = rows.find((row) => !known.has(read(step(side, row))));
    if (alone || !rows.length)
      return { does: tell(side, path, alone), other: t("Does not do this.") };
    return { does: step(side, rows[0]), other: t("Does this less often.") };
  }

  const conditions = (passed: boolean | null) =>
    passed === null
      ? t("Whether the conditions pass is not known.")
      : passed
        ? t("The conditions pass.")
        : t("The conditions do not pass.");
  const ends = ({ run, words }: typeof now) =>
    endWords(run, words).join(" ") || t("It goes on to the last step.");

  function rowOf(difference: Difference): Row<Spot> {
    // In a blueprint there is no step to go to.
    const line = (path: string): Spot | undefined =>
      answer.blueprint === undefined ? { step: placeOf(path).here } : undefined;
    switch (difference.what) {
      case "conditions":
        return {
          text: inSaved(conditions(difference.saved)),
          more: [inNow(conditions(difference.draft))],
        };
      case "only": {
        const { path } = difference;
        if (difference.in === "saved") {
          const { does, other } = only(saved, now, path);
          return { text: inSaved(does), more: [inNow(other)] };
        }
        const { does, other } = only(now, saved, path);
        return { text: inSaved(other), more: [inNow(does)], line: line(path) };
      }
      case "branch":
      case "order":
      case "step": {
        const { before, after, same } = both(
          difference.saved,
          difference.draft,
        );
        const more = [inNow(after)];
        if (difference.what === "order")
          more.push(speak.say(t("They do this at another moment in the run.")));
        else if (same)
          more.push(
            speak.say(t("The difference is in the details of this step.")),
          );
        return { text: inSaved(before), more, line: line(difference.draft) };
      }
      case "end":
        return { text: inSaved(ends(saved)), more: [inNow(ends(now))] };
      case "other":
        return {
          text: [t("There is a difference that Spook cannot put into words.")],
        };
    }
  }

  const rows = compared.differences.map(rowOf);
  return {
    result: comparedText(compared),
    rows,
    notes: notesOf(answer, compared, now.words.stepName),
  };
}

type Done = Exclude<Compared, { how: "not_compared" }>;

function comparedText({ how, identical }: Done) {
  if (how === "different")
    return t("With these values, they do not do the same.");
  if (how === "unknown")
    return t("Spook found no difference, but not everything is known.");
  return identical
    ? t("Both do the same, whatever the values are.")
    : t("With these values, both do the same.");
}

function notesOf(
  answer: RunAnswer,
  { how, identical, notKnown, until }: Done,
  stepName: (path: string) => string,
) {
  const notes = [];
  if (identical) notes.push(t("At most, their names and descriptions differ."));
  else if (how === "same")
    notes.push(t("With other values they can still differ."));
  if (notKnown.length)
    notes.push(
      t(
        "Whether these steps differ is not known: {0}.",
        listText(notKnown.map(({ draft }) => stepName(draft))),
      ),
    );
  if (until?.draft)
    notes.push(
      t(
        "Spook compared them up to the step “{0}”. Whether they differ after that is not known.",
        stepName(until.draft),
      ),
    );
  else if (until)
    notes.push(
      t(
        "Spook could not follow the saved version to its end. Whether they differ after that is not known.",
      ),
    );
  if (answer.saved?.there && !answer.saved.loaded)
    notes.push(
      t(
        "Home Assistant has not loaded the saved version, so that is not what happens now.",
      ),
    );
  return notes;
}
