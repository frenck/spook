import { t } from "../../i18n.ts";
import type { Speaker } from "../why/speaker.ts";
import type { End, Reason, ScriptRun } from "./facts.ts";
import { type StepRow, stepRow } from "./step-row.ts";

// Called by its name, a script is waited for. Started with this, it is not.
export const startsScripts = "script.turn_on";

type Words = (reason: Reason) => string;

export function scriptRow(
  called: ScriptRun,
  action: string | undefined,
  speak: Speaker,
  words: Words,
): StepRow {
  const name = speak.entity(called.id);
  if (!called.runs)
    return stepRow(
      t("Would not start the script {0}.", name),
      words(called.why),
    );
  const turn = called.waits
    ? t("It can be running already. Then it waits until that is done.")
    : undefined;
  if (action !== startsScripts)
    return stepRow(t("Would run the script {0}.", name), turn);
  return stepRow(
    t("Would start the script {0}, and not wait for it.", name),
    t(
      "What it does happens next to the steps after this one. Which of them comes first is not known.",
    ),
    turn,
  );
}

// How a script ends, when that is not at its last step.
export function scriptEnd(end: End, words: Words): string[] {
  switch (end.how) {
    case "error":
      return [
        t("Here this script would stop with an error."),
        words(end.error),
      ];
    case "cannot_tell":
      return [
        t("From here on Spook does not know what this script does."),
        words(end.why),
      ];
    case "stopped":
      return [words(end.why ?? { code: "ends_this_script", facts: {} })];
    // Its last step says so.
    case "condition_failed":
    case "finished":
      return [];
  }
}
