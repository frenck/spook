import { t } from "../../i18n.ts";
import { accessible } from "../accessibility.ts";
import { detailLabel, stepOutcome } from "./presentation.ts";
import { type Snapshot, stepName } from "./recording.ts";
import { runTimestamp } from "./trace-data.ts";

const lines = (parts: (string | false | undefined)[]) =>
  parts.filter(Boolean).join("\n");

// What the status bar says of the run that is open, and of the selected step.
export function traceStatus(
  snapshot: Snapshot,
  sentence: string,
  hasSource: boolean,
) {
  const { steps, run, index, clock } = snapshot;
  const step = steps[index];
  const outcome = t(run.outcome);
  const time = runTimestamp(clock, run);
  const browse = t("Browse recorded steps");
  if (!step)
    return {
      text: `$(history) ${outcome} · ${t("No steps")}`,
      tooltip: lines([sentence, time, browse]),
      accessibilityInformation: accessible(
        t("Recorded run"),
        outcome,
        t("No recorded steps"),
        sentence,
      ),
    };

  const position = `${index + 1}/${steps.length}`;
  const text = [outcome, position, stepOutcome(step)];
  if (!hasSource) text.push(t("No source"));
  return {
    text: "$(history) " + text.join(" · "),
    tooltip: lines([
      sentence,
      time,
      stepName(snapshot, step),
      step.path,
      detailLabel(step.detail),
      browse,
    ]),
    accessibilityInformation: accessible(
      t("Recorded run"),
      outcome,
      t("Step {0} of {1}", index + 1, steps.length),
      stepOutcome(step),
      !hasSource && t("Source unavailable"),
      browse,
      sentence,
    ),
  };
}
