import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { display } from "../explore/inspection/attributes.ts";
import { readableKey } from "../home/domain-names.ts";
import { ruleList } from "../live/rule-format.ts";
import { scheduleRule } from "../live/schedule-condition.ts";
import { text, texts } from "../why/facts.ts";
import type { Speaker } from "../why/speaker.ts";
import { nodeAt } from "./config-path.ts";
import type { Condition, Reason, Run } from "./facts.ts";
import { mark, type Pretence, type StepRow, stepRow } from "./step-row.ts";
import { written } from "./words.ts";

// Words a condition: whether it passes, what it saw, and what it has to be.
export function conditionWords({
  speak,
  config,
  run,
  pretence,
  words,
  stateAt,
}: {
  speak: Speaker;
  config: Record<string, unknown>;
  run: Run;
  pretence: Pretence;
  words: (reason: Reason) => string;
  // What the walk saw of an entity, at the step of a path.
  stateAt: (id: string, path: string) => string | undefined;
}) {
  function wanted(row: Record<string, unknown>, id: string) {
    if (row.condition === "state") {
      const states = texts(row.state);
      if (!states.length) return;
      const choice = ruleList(
        states.map((state) =>
          row.attribute === undefined ? speak.state(id, state) : written(state),
        ),
        "disjunction",
      );
      return row.for === undefined
        ? t("It has to be: {0}.", choice)
        : t("It has to be this for long enough: {0}.", choice);
    }
    if (row.condition !== "numeric_state") return;
    const limit = (value: unknown) =>
      typeof value === "string" && /^[a-z_]+\.[a-z0-9_]+$/.test(value)
        ? speak.entity(value)
        : row.attribute === undefined
          ? speak.measured(id, value)
          : written(value);
    const above = row.above ?? undefined;
    const below = row.below ?? undefined;
    if (above !== undefined && below !== undefined)
      return t(
        "It has to be above {0} and below {1}.",
        limit(above),
        limit(below),
      );
    if (above !== undefined) return t("It has to be above {0}.", limit(above));
    if (below !== undefined) return t("It has to be below {0}.", limit(below));
  }

  // The value of each entity, the way the condition saw it.
  function seen(checked: Condition, row: Record<string, unknown>) {
    const ids = texts(row.entity_id);
    const attribute = text(row.attribute);
    return ids.flatMap((id) => {
      if (
        run.lookedAt.some((look) => look.about === "missing" && look.id === id)
      )
        return [t("Not in Home Assistant: {0}.", speak.entity(id))];
      if (attribute) {
        const looked = run.lookedAt.find(
          (look) =>
            look.about === "attribute" &&
            look.id === id &&
            look.attribute === attribute,
        );
        if (looked?.about !== "attribute") return [];
        const { value } = looked;
        if (value && value.known !== "all") return [];
        const name = speak.entity(id) + " · " + display(attribute, 60);
        const held = value
          ? mark(written(value.value), pretence.attribute(id, attribute))
          : t("(empty)");
        return [t("{0}: {1}", name, held) + "."];
      }
      const state = stateAt(id, checked.path);
      if (state === undefined) return [];
      const shown =
        row.condition === "numeric_state"
          ? speak.measured(id, state)
          : speak.state(id, state);
      const held = mark(shown, pretence.state(id));
      return [t("{0}: {1}", speak.entity(id), held) + "."];
    });
  }

  // The YAML of a condition in a script or a blueprint is not here. What it saw
  // says most of it, when it looked at one thing.
  function fromWhatItSaw({ kind, path, saw }: Condition) {
    const node: Record<string, unknown> = { condition: kind };
    const [look, ...others] = run.lookedAt.filter(
      ({ at, about }) =>
        at === path && (about === "state" || about === "attribute"),
    );
    if (!look || others.length || !("id" in look)) return node;
    node.entity_id = look.id;
    if (look.about === "attribute") node.attribute = look.attribute;
    // With a duration in it, the state alone is not what it is about.
    const seen = saw?.known === "all" && mapping(saw.value) ? saw.value : {};
    if (seen.duration !== undefined) return node;
    return {
      ...node,
      state: seen.wanted_state,
      above: seen.wanted_state_above,
      below: seen.wanted_state_below,
    };
  }

  function detail(checked: Condition): string[] {
    const { kind, path } = checked;
    const inFile = nodeAt(config, path);
    const node = mapping(inFile) ? inFile : fromWhatItSaw(checked);
    if (kind === "and") return [t("All of these have to pass.")];
    if (kind === "or") return [t("One of these has to pass.")];
    if (kind === "not") return [t("None of these should pass.")];

    const lines = [];
    const alias = text(node.alias);
    if (alias) lines.push(t("It is called “{0}”.", display(alias, 80)));
    if (kind === "template") return lines;
    if (kind === "state" || kind === "numeric_state") {
      const need = wanted(node, texts(node.entity_id)[0] ?? "");
      return [...seen(checked, node), ...(need ? [need] : []), ...lines];
    }

    const clock =
      checked.saw?.known === "all" && mapping(checked.saw.value)
        ? text(checked.saw.value.now_time)
        : undefined;
    if (clock)
      lines.push(t("The time is {0}.", mark(clock.slice(0, 5), pretence.time)));
    const rule =
      node === inFile &&
      scheduleRule(
        Object.fromEntries(
          Object.entries(node).filter(
            ([key]) => key !== "alias" && key !== "enabled",
          ),
        ),
      );
    if (rule) lines.push(rule);
    else if (!clock)
      lines.push(
        t("It is a condition of the type {0}.", display(readableKey(kind), 60)),
      );
    return lines;
  }

  function condition(checked: Condition): StepRow {
    const rows = checked.parts.map(condition);
    const base = { rows, path: checked.path };
    const errors = checked.templateErrors.map(words);
    switch (checked.says) {
      case "yes":
        return {
          ...stepRow(t("Condition passes."), ...detail(checked), ...errors),
          ...base,
        };
      case "no":
        return {
          ...stepRow(
            checked.error
              ? t("Condition does not pass, because it goes wrong.")
              : t("Condition does not pass."),
            checked.error && words(checked.error),
            ...detail(checked),
            ...errors,
          ),
          ...base,
        };
      case "unknown":
        return {
          ...stepRow(
            t("Whether this condition passes is not known."),
            words(checked.why),
          ),
          ...base,
        };
      case "skipped":
        return {
          ...stepRow(
            checked.because === "disabled"
              ? t("Condition is disabled, so it counts as passed.")
              : t("Condition is not looked at: the ones before it decide."),
          ),
          ...base,
        };
    }
  }

  return condition;
}
