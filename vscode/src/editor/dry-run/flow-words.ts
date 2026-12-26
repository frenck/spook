import { countText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { display } from "../explore/inspection/attributes.ts";
import { text } from "../why/facts.ts";
import { nodeAt } from "./config-path.ts";
import type { Reason, Step } from "./facts.ts";
import { type StepRow, stepRow } from "./step-row.ts";
import { itemsLine } from "./value-lines.ts";
import { lasting } from "./words.ts";

// Words the steps that decide what comes after them: loops, choices and waits.

export type RepeatStep = Extract<Step, { kind: "repeat" }>;
type BranchStep = Extract<Step, { kind: "if" | "choose" }>;
type WaitingStep = Extract<
  Step,
  { kind: "delay" | "wait_template" | "wait_for_trigger" }
>;

function endlessText(by: RepeatStep["by"]) {
  switch (by) {
    case "while":
      return t("Would repeat this for as long as its conditions pass.");
    case "until":
      return t("Would repeat this until its conditions pass.");
    default:
      return t("Would repeat this.");
  }
}

function loopText({ by, times }: RepeatStep) {
  if (times === undefined) return endlessText(by);
  if (!times)
    return by === "while"
      ? t("Would skip this, because its conditions do not pass.")
      : t("Would skip this, because it repeats 0 times.");
  switch (by) {
    case "for_each":
      return countText(
        times,
        "Would do this for {0} item.",
        "Would do this for each of {0} items.",
      );
    case "while":
      return countText(
        times,
        "Would repeat this for as long as its conditions pass: {0} time.",
        "Would repeat this for as long as its conditions pass: {0} times.",
      );
    case "until":
      return countText(
        times,
        "Would repeat this until its conditions pass: {0} time.",
        "Would repeat this until its conditions pass: {0} times.",
      );
    default:
      return countText(
        times,
        "Would do this {0} time.",
        "Would do this {0} times.",
      );
  }
}

export function loopRow(step: RepeatStep): StepRow {
  const { times, walked } = step;
  return stepRow(
    loopText(step),
    itemsLine(step.items),
    walked && walked !== times ? t("It gets to round {0}.", walked) : undefined,
  );
}

export function branchText(
  { kind, path, takes }: BranchStep,
  config: Record<string, unknown>,
): string {
  switch (takes) {
    case "then":
      return t("Its conditions pass, so it does “then”.");
    case "else":
      return t("Its conditions do not pass, so it does “else”.");
    case "default":
      return t("None of its options pass, so it does the default.");
    case "none":
      return kind === "if"
        ? t("Its conditions do not pass, so it skips this.")
        : t("None of its options pass, so it skips this.");
    case undefined:
      return kind === "if"
        ? t("Whether its conditions pass is not known.")
        : t("Which option it takes is not known.");
  }
  const option = nodeAt(config, `${path}/choose/${takes}`);
  const alias = mapping(option) && text(option.alias);
  return alias
    ? t("Would take the option “{0}”.", display(alias, 80))
    : t("Would take option {0}.", takes + 1);
}

function limitText({ timeout, goesOnAfterTimeout }: WaitingStep) {
  if (timeout === undefined) return;
  const most = lasting(timeout);
  return goesOnAfterTimeout === false
    ? t("After {0} it stops waiting, and the run ends.", most)
    : t("After {0} it stops waiting, and the run goes on.", most);
}

// The walk does not wait, so what follows is about a home that can be another
// one by then. `meanwhile` says so.
export function waitingRow(
  step: WaitingStep,
  words: (reason: Reason) => string,
  meanwhile: () => string,
): StepRow {
  if (step.kind === "delay") {
    if (step.seconds === undefined)
      return stepRow(t("Would wait."), meanwhile());
    return step.seconds
      ? stepRow(t("Would wait {0}.", lasting(step.seconds)), meanwhile())
      : stepRow(t("Would not wait."));
  }

  const { kind, waits } = step;
  if (waits === false)
    return stepRow(
      kind === "wait_template" && step.trueNow
        ? t("Would not wait: its template is true already.")
        : t("Would not wait."),
    );
  if (kind === "wait_for_trigger")
    return stepRow(
      t("Would wait for a trigger."),
      limitText(step),
      meanwhile(),
    );
  return stepRow(
    waits
      ? t("Would wait until its template is true.")
      : t("Whether it waits is not known."),
    step.why && words(step.why),
    limitText(step),
    meanwhile(),
  );
}
