import { countText, listText, t } from "../../i18n.ts";
import { notesFor } from "../answer/notes.ts";
import { display } from "../explore/inspection/attributes.ts";
import { plain, type Speaker } from "../why/speaker.ts";
import type { Row, Story } from "../why/story.ts";
import { type DryRunAnswer, placeOf, type Reason, type Run } from "./facts.ts";
import { effects, runRows } from "./rows.ts";
import { type Pretence, type StepRow, stepRow } from "./step-row.ts";
import { stepWords } from "./step-words.ts";
import { reasonWords } from "./words.ts";

export type RunAnswer = Extract<DryRunAnswer, { told: "run" }>;

// Where a line of the answer is: a step, by the path of a trace, or a place
// Home Assistant refuses, by the names in the YAML.
export type Spot = { step: string } | { yaml: (string | number)[] };

export type DryRunStory = Omit<Story<Spot>, "heading"> & { result: string };

// How many names fit in a sentence that is still easy to read.
const few = 3;

export function shortList(names: string[]) {
  if (names.length <= few + 1) return listText(names);
  return listText([...names.slice(0, few), t("{0} more", names.length - few)]);
}

function changedText(
  { entities, actions }: ReturnType<typeof effects>,
  speak: Speaker,
) {
  const changed = shortList(entities.map(speak.name));
  const does = shortList(actions.map((action) => display(action)));
  if (entities.length && actions.length)
    return t("This would change {0}, and run {1}.", changed, does);
  if (entities.length) return t("This would change {0}.", changed);
  if (actions.length) return t("This would run {0}.", does);
  return t("This would change something.");
}

const stoppedAtTheTop = (run: Run) =>
  run.end.how === "condition_failed" && run.conditions?.says === "no";

function nothingText(run: Run) {
  if (stoppedAtTheTop(run))
    return t("This would change nothing, because a condition does not pass.");
  const calls = run.steps.filter(
    (step) =>
      step.kind === "call_service" && !step.disabled && !step.scripts?.length,
  );
  if (
    calls.length &&
    calls.every(
      (step) =>
        step.kind === "call_service" &&
        (step.verdict?.is === "already" ||
          (step.entities.length > 0 &&
            step.entities.every(({ is }) => is === "already"))),
    )
  )
    return t("This would change nothing, because everything is so already.");
  return t("This would change nothing, because no step changes something.");
}

function changesText(run: Run, speak: Speaker): string[] {
  switch (run.changes) {
    case "nothing":
      return [nothingText(run)];
    case "unknown":
      return [t("Whether this would change something is not known.")];
    case "something": {
      const found = effects(run.steps);
      const changed = changedText(found, speak);
      if (!found.unknown.length) return [changed];
      return [
        changed,
        t(
          "Whether this would change {0} is not known.",
          shortList(found.unknown.map(speak.name)),
        ),
      ];
    }
  }
}

// The answer in one sentence, and how the run ends when that is not simply at
// its last step.
function resultText(run: Run, speak: Speaker) {
  const parts = changesText(run, speak);
  if (run.end.how === "error") parts.push(t("It would stop with an error."));
  else if (run.end.how === "cannot_tell" && run.changes === "something")
    parts.push(t("What it does after that is not known."));
  else if (run.end.how === "condition_failed" && !stoppedAtTheTop(run))
    parts.push(t("It would stop at a condition."));
  return parts.join(" ");
}

function limitNotes(limits: string[]) {
  return notesFor(limits, {
    steps_cut: () => t("There are more steps than Spook can show."),
    entities_cut: () =>
      t("Some actions have more entities than Spook can show."),
    looked_at_cut: () => t("It looked at more values than Spook can show."),
  });
}

// The words for one of the versions, with the YAML it was walked from.
export function wordsOf(
  run: Run,
  answer: Pick<DryRunAnswer, "entities">,
  config: Record<string, unknown>,
  speak: Speaker,
  pretence: Pretence,
) {
  return stepWords({
    speak,
    config,
    run,
    entities: answer.entities,
    pretence,
  });
}

export function endWords(
  run: Run,
  words: ReturnType<typeof wordsOf>,
): string[] {
  const { end } = run;
  switch (end.how) {
    case "error":
      return [t("Here it would stop with an error."), words.reason(end.error)];
    case "cannot_tell":
      return [
        t("From here on Spook does not know what happens."),
        words.reason(end.why),
      ];
    case "stopped":
      return end.why ? [words.reason(end.why)] : [];
    case "condition_failed":
      return stoppedAtTheTop(run)
        ? []
        : [t("Here it would stop. The steps after this are not done.")];
    case "finished":
      return [];
  }
}

export function runStory(
  answer: RunAnswer,
  config: Record<string, unknown>,
  speak: Speaker,
  pretence: Pretence,
): DryRunStory {
  const { run } = answer;
  const words = wordsOf(run, answer, config, speak, pretence);
  const steps: StepRow[] = [];
  if (run.conditions?.says === "skipped")
    steps.push(stepRow(t("Its conditions are left out.")));
  else if (run.conditions)
    steps.push(...run.conditions.checked.map(words.condition));
  steps.push(...runRows(run, words, speak, endWords(run, words)));

  // In a blueprint there is no step to go to. A step in a script is not in this
  // file, but the one that calls it is.
  const place = (path?: string): Spot | undefined =>
    answer.blueprint === undefined && path?.includes("/")
      ? { step: placeOf(path).here }
      : undefined;
  const said: string[] = [];
  const explained = new Set<string>();
  function rowOf({ text, more, rows, path }: StepRow): Row<Spot> {
    said.push(...more.map((line) => plain(speak.say(line))));
    const lines = more.filter((line) => {
      const again = explained.has(line);
      if (words.isExplanation(line)) explained.add(line);
      return !again;
    });
    return {
      text: speak.say(text),
      more: lines.map(speak.say),
      rows: rows.map(rowOf),
      line: place(path),
    };
  }
  const rows = steps.map(rowOf);

  const inText = reasonWords({
    entity: speak.name,
    state: speak.state,
    step: words.stepName,
  });
  const once = (reasons: Reason[]) => [...new Set(reasons.map(inText))];
  // Most of what makes it unsure is told at its step already.
  const unsure = run.unsure.filter(
    (why) => !said.some((line) => line.includes(inText(why))),
  );

  const notes = once(run.notes);
  if (answer.blueprint !== undefined)
    notes.push(t("This uses a blueprint, so the steps are in there."));
  if (unsure.length)
    notes.push(
      t("This can turn out otherwise, because not everything is known."),
      ...once(unsure),
    );
  if (run.mayReach.length)
    notes.push(...once(run.mayReach.map(({ why }) => why)));
  notes.push(...limitNotes(run.limits));
  return { result: resultText(run, speak), rows, notes };
}

// What the answer is about: the home of when, how many values of it are
// pretended, and the time that is.
export function aboutText(moment: string, pretended: number, at?: string) {
  return [homeText(moment, pretended, at), t("Nothing was switched.")].join(
    " ",
  );
}

function homeText(moment: string, pretended: number, at?: string) {
  if (pretended) {
    const home = countText(
      pretended,
      "With your home as it is at {1}, and {0} pretended value.",
      "With your home as it is at {1}, and {0} pretended values.",
      moment,
    );
    return at ? home + " " + t("The time is pretended to be {0}.", at) : home;
  }
  return at
    ? t(
        "With your home as it is at {0}, and a pretended time: {1}.",
        moment,
        at,
      )
    : t("With your home as it is at {0}.", moment);
}
