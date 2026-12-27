import { listText, t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { NamedEntity } from "../why/facts.ts";
import type { Speaker } from "../why/speaker.ts";
import { callWords } from "./call-words.ts";
import { conditionWords } from "./condition-words.ts";
import { stepName } from "./config-path.ts";
import type { End, Run, ScriptRun, Step } from "./facts.ts";
import { branchText, loopRow, waitingRow } from "./flow-words.ts";
import { scriptEnd, scriptRow } from "./script-words.ts";
import { type Pretence, type StepRow, stepRow } from "./step-row.ts";
import { dataLine, valueLines } from "./value-lines.ts";
import { reasonWords, written } from "./words.ts";

// Words one walk, step by step.
export function stepWords({
  speak,
  config,
  run,
  entities,
  pretence,
}: {
  speak: Speaker;
  config: Record<string, unknown>;
  run: Run;
  entities: Map<string, NamedEntity>;
  pretence: Pretence;
}) {
  const nameOf = (path: string) => stepName(config, path, speak.name);
  const words = reasonWords({
    entity: speak.entity,
    state: speak.state,
    step: nameOf,
  });
  const names = (ids: string[]) => listText(ids.map(speak.entity));

  // What says why, and not what happens. After a wait it is the same for every
  // step, and then reading it once is enough.
  const explanations = new Set<string>();
  function explains(line: string) {
    explanations.add(line);
    return line;
  }

  // What the walk saw of an entity, at this step or else the closest one around
  // it. In a loop that is the same in every round: what an earlier step changed
  // is not known anymore.
  function stateAt(id: string, path: string) {
    const found = run.lookedAt.filter(
      (look) => look.about === "state" && look.id === id,
    ) as { at: string; state: string }[];
    const [here] = found
      .filter(({ at }) => path === at || path.startsWith(at + "/"))
      .sort((one, other) => other.at.length - one.at.length);
    return (here ?? found[0])?.state ?? entities.get(id)?.state;
  }

  const condition = conditionWords({
    speak,
    config,
    run,
    pretence,
    words,
    stateAt,
  });

  const call = callWords({
    speak,
    entities,
    pretence,
    words,
    explains,
    stateAt,
  });
  // It is the same after every wait, so it is only read once.
  const meanwhile = () =>
    explains(
      t(
        "What comes after this is with your home as it is now. Things can change while it waits.",
      ),
    );

  // What several steps do, when they are not told one by one.
  function together(ids: string[], actions: string[]) {
    const lines: string[] = [];
    if (ids.length)
      lines.push(t("Together they would change {0}.", names(ids)));
    if (actions.length)
      lines.push(
        t(
          "Together they would run {0}.",
          listText(actions.map((action) => display(action))),
        ),
      );
    return lines;
  }

  function body(step: Step): StepRow {
    switch (step.kind) {
      case "call_service":
        return call(step);
      case "condition":
        return step.checked.length
          ? condition(step.checked[0])
          : stepRow(nameOf(step.path));
      case "repeat":
        return loopRow(step);
      case "if":
      case "choose":
        return {
          ...stepRow(branchText(step, config)),
          rows: step.checked.map(condition),
        };
      case "delay":
      case "wait_template":
      case "wait_for_trigger":
        return waitingRow(step, words, meanwhile);
      case "event":
        return stepRow(
          t("Would fire the event {0}.", display(step.event)),
          dataLine(step.data, words),
          step.listened &&
            t("Something listens for it, and what that does is not known."),
          ...step.templateErrors.map(words),
        );
      case "variables": {
        const set = valueLines(step.variables);
        return stepRow(
          set.length ? t("Would set {0}.", set.join(" · ")) : nameOf(step.path),
        );
      }
      case "stop":
        return stepRow(
          t("Would stop here."),
          step.message
            ? t("Its message is: “{0}”", written(step.message))
            : undefined,
        );
      case "set_conversation_response": {
        const { response } = step;
        if (response?.known !== "all")
          return stepRow(
            t("Would answer the conversation, with text that is not known."),
            response?.known === "nothing" ? words(response.why) : undefined,
          );
        return stepRow(
          response.value === null
            ? t("Would answer the conversation with nothing.")
            : t(
                "Would answer the conversation: “{0}”",
                written(response.value),
              ),
        );
      }
      case "other":
        return stepRow(nameOf(step.path));
    }
  }

  function step(row: Step): StepRow {
    if (row.disabled)
      return {
        ...stepRow(t("Disabled, so skipped: {0}.", nameOf(row.path))),
        path: row.path,
      };
    const { more, ...rest } = body(row);
    const notes = [
      row.passedOver &&
        t("This step goes wrong, and continue_on_error lets the run go on.") +
          " " +
          words(row.passedOver),
      row.endsSequence && words(row.endsSequence),
      row.note && words(row.note),
    ].filter((note) => !!note) as string[];
    return { ...rest, more: [...more, ...notes], path: row.path };
  }

  return {
    step,
    script: (called: ScriptRun, action: string | undefined) =>
      scriptRow(called, action, speak, words),
    scriptEnd: (end: End) => scriptEnd(end, words),
    together,
    condition,
    reason: words,
    isExplanation: (line: string) => explanations.has(line),
    stepName: nameOf,
  };
}
