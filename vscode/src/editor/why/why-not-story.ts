import { countText, t } from "../../i18n.ts";
import { mapping, mappings } from "../../protocol/values.ts";
import { display } from "../explore/inspection/attributes.ts";
import { readableKey } from "../home/domain-names.ts";
import { ruleList } from "../live/rule-format.ts";
import { scheduleRule } from "../live/schedule-condition.ts";
import { scheduleTriggerRule } from "../live/schedule-trigger.ts";
import {
  amount,
  type Fact,
  moment,
  text,
  texts,
  type WhyNotAnswer,
} from "./facts.ts";
import type { Speaker } from "./speaker.ts";
import {
  keepNote,
  leftOutNote,
  limitNotes,
  problemStory,
  type Row,
  type Story,
} from "./story.ts";

// A kept run shows what happened. The history only shows what fits.
function source(finding: Fact) {
  const on = texts(finding.rests_on);
  if (on.some((name) => name.startsWith("recorder_")))
    return t("Worked out from the history");
  if (on.includes("trace")) return t("From a kept run");
  if (on.includes("live_state")) return t("From how it is now");
}

function limitText(id: string, value: unknown, speak: Speaker) {
  return typeof value === "string" && /^[a-z_]+\.[a-z0-9_]+$/.test(value)
    ? value
    : speak.measured(id, value);
}

// What the condition asked of one entity, in words. Undefined when its facts
// are of a kind there is no plain sentence for.
function asked(condition: Fact, id: string, speak: Speaker) {
  if (condition.attribute !== undefined) return;
  const what = speak.entity(id);
  if (condition.condition === "numeric_state") {
    const above = condition.above ?? undefined;
    const below = condition.below ?? undefined;
    if (above !== undefined && below !== undefined)
      return t(
        "{0} had to be above {1} and below {2}.",
        what,
        limitText(id, above, speak),
        limitText(id, below, speak),
      );
    if (above !== undefined)
      return t("{0} had to be above {1}.", what, limitText(id, above, speak));
    if (below !== undefined)
      return t("{0} had to be below {1}.", what, limitText(id, below, speak));
    return;
  }

  const states = texts(condition.state);
  if (condition.condition !== "state" || !states.length) return;
  return t(
    "{0} had to be {1}.",
    what,
    ruleList(
      states.map((state) => speak.state(id, state)),
      "disjunction",
    ),
  );
}

function conditionWords(finding: Fact, speak: Speaker): string[] {
  const { condition } = finding;
  const seen = mapping(finding.seen) ? finding.seen : {};
  if (typeof condition === "string")
    return [t("It was a template, and it said no.")];
  if (!mapping(condition)) return [];

  const words = [];
  const alias = text(condition.alias);
  if (alias) words.push(t("It is called “{0}”.", display(alias, 80)));

  const time = text(seen.time);
  const schedule = scheduleRule(
    Object.fromEntries(
      Object.entries(condition).filter(([key]) => key !== "alias"),
    ),
  );
  if (schedule)
    return [...words, schedule, ...(time ? [t("It was {0}.", time)] : [])];

  const id = text(seen.entity_id) ?? texts(condition.entity_id)[0];
  const wanted = id && asked(condition, id, speak);
  if (!wanted) {
    const kind = text(condition.condition);
    return kind
      ? [
          ...words,
          t(
            "It was a condition of the type {0}.",
            display(readableKey(kind), 60),
          ),
        ]
      : words;
  }

  const state = seen.state;
  // It had the state, and still said no: it had to be that way for longer.
  if (
    condition.for !== undefined &&
    texts(condition.state).includes(String(state))
  )
    return [
      ...words,
      t(
        "{0} was {1}, but not for long enough.",
        speak.entity(id),
        speak.state(id, state),
      ),
    ];
  if (state === undefined || state === null) return [...words, wanted];
  const was =
    typeof state === "number"
      ? speak.measured(id, state)
      : speak.state(id, state);
  return [...words, wanted, t("It was {0}.", was)];
}

// What one watched entity did, while its trigger waited for something else.
function watchedWords(watched: Fact, speak: Speaker, stopped: boolean) {
  const id = text(watched.entity_id);
  if (!id) return [];
  const what = speak.entity(id);
  if (watched.not_on_record)
    return [t("{0} is not on record, so what it did is not known.", what)];

  const missed = mapping(watched.missed) ? watched.missed : {};
  const states = texts(missed.to);
  if (states.length)
    return [
      t(
        "{0} did not change to {1}.",
        what,
        ruleList(
          states.map((state) => speak.state(id, state)),
          "disjunction",
        ),
      ),
    ];
  for (const bound of ["above", "below"] as const) {
    if (missed[bound] === undefined) continue;
    const above = bound === "above";
    const limit = speak.measured(id, missed[bound]);
    const reached = above ? watched.highest : watched.lowest;
    const words = [
      above
        ? t("{0} did not go above {1}.", what, limit)
        : t("{0} did not go below {1}.", what, limit),
    ];
    if (typeof reached === "number") {
      const value = speak.measured(id, reached);
      words.push(
        above
          ? t("The highest was {0}.", value)
          : t("The lowest was {0}.", value),
      );
    }
    return words;
  }

  const changes = amount(watched.changes) ?? 0;
  const words = [];
  if (watched.incomplete)
    words.push(t("{0} changed too often to read all of it.", what));
  else if (!changes) return [t("{0} did not change.", what)];
  else
    words.push(
      countText(
        changes,
        "{1} changed {0} time.",
        "{1} changed {0} times.",
        what,
      ),
    );
  // For an automation that was off there is no riddle left.
  if (!stopped)
    words.push(t("The records do not say why that did not start it."));
  return words;
}

function triggerRow(
  trigger: Fact,
  id: string,
  speak: Speaker,
  stopped: boolean,
) {
  const platform = text(trigger.platform);
  const path = text(trigger.path);
  const line = path ? { id, path, trigger } : undefined;
  const type = display(readableKey(platform ?? ""), 60);
  if (trigger.enabled === false)
    return {
      text: [t("Its trigger of the type {0} is disabled in the YAML.", type)],
      line,
    };

  const words = mappings(trigger.watched).flatMap((watched) =>
    watchedWords(watched, speak, stopped),
  );
  if (!words.length) {
    const rule = scheduleTriggerRule({ ...trigger, trigger: platform });
    words.push(
      type
        ? t("Its trigger of the type {0} did not start it.", type)
        : t("One of its triggers did not start it."),
      rule ?? t("Spook cannot look back at what that waited for."),
    );
  }
  const [first, ...more] = words.map((sentence) => speak.say(sentence));
  return { text: first, more, line };
}

function ranWords(finding: Fact, at: string) {
  if (finding.ended === null || finding.ended === undefined)
    return [t("It did run, at {0}. It is still running.", at)];
  const words = [t("It did run, at {0}.", at)];
  if (finding.at_step) words.push(t("A condition in its actions stopped it."));
  else if (finding.ended === "cancelled") words.push(t("It was cancelled."));
  else if (finding.ended === "aborted")
    words.push(t("It stopped before the end of its actions."));
  return words;
}

function findingWords(
  finding: Fact,
  answer: WhyNotAnswer,
  speak: Speaker,
): string[] {
  const when = moment(finding.when);
  const at = when === undefined ? "" : speak.moment(when);
  switch (finding.finding) {
    case "ran":
      return ranWords(finding, at);
    case "ran_without_trace":
      return [
        countText(
          amount(finding.runs) ?? 1,
          "It did run {0} time, at {1}.",
          "It did run {0} times, the last at {1}.",
          at,
        ),
        t("The steps of that are not kept."),
      ];
    case "condition_said_no":
      return [
        t("A trigger happened at {0}, and a condition said no.", at),
        ...conditionWords(finding, speak),
      ];
    case "still_running":
      return [
        t(
          "A trigger happened at {0}, but an earlier run was still going. Its mode is single, so it was skipped.",
          at,
        ),
      ];
    case "too_many_runs":
      return [
        t(
          "A trigger happened at {0}, but as many runs were going as its mode allows, so it was skipped.",
          at,
        ),
      ];
    case "error": {
      const error = text(finding.error);
      return [
        t("It did run, at {0}, and stopped with an error.", at),
        ...(error ? [display(error, 240)] : []),
      ];
    }
    case "trigger_did_not_fire":
      return [
        t(
          "One of its triggers looked at a change at {0}, and did not fire.",
          at,
        ),
      ];
    case "was_off":
    case "was_not_on": {
      const start = speak.moment(moment(finding.start) ?? answer.start);
      const end = speak.moment(moment(finding.end) ?? answer.end);
      return [
        finding.finding === "was_off"
          ? t("It was turned off from {0} to {1}.", start, end)
          : t(
              "It was not loaded from {0} to {1}. Its state was {2}.",
              start,
              end,
              speak.state(answer.id, finding.state),
            ),
      ];
    }
    case "is_off_now":
      return [
        t("It is not turned on now. Whether it was before is not on record."),
      ];
    case "never_triggered":
      return [
        mappings(finding.triggers).length
          ? t("None of its triggers started it.")
          : t("It has no triggers."),
      ];
    case "no_action_starts":
      return [
        t(
          "It did not start its actions. Whether a trigger happened and a condition said no is not known.",
        ),
      ];
    case "no_runs_seen":
      return [
        t(
          "There is no kept run of this time, so whether it did run is not known.",
        ),
      ];
  }
  return [];
}

// The same reason, over and over: a day of it is one line with a count.
function reasonOf(finding: Fact) {
  const { finding: kind, at_step, condition, error, ended, state } = finding;
  return JSON.stringify([kind, at_step, condition, error, ended, state]);
}

function fold(findings: Fact[]) {
  const groups = new Map<string, { finding: Fact; count: number }>();
  for (const finding of findings) {
    const reason = reasonOf(finding);
    const group = groups.get(reason);
    if (group) group.count++;
    else groups.set(reason, { finding, count: 1 });
  }
  return [...groups.values()];
}

function traceNotes(findings: Fact[], speak: Speaker) {
  const notes = [];
  for (const finding of findings) {
    if (finding.finding === "no_traces")
      notes.push(t("Home Assistant keeps no runs of this automation."));
    if (finding.finding !== "traces_do_not_reach_back") continue;
    const oldest = moment(finding.oldest_trace);
    if (oldest !== undefined)
      notes.push(
        t(
          "The oldest kept run is from {0}. Before that, a condition that said no is not on record.",
          speak.moment(oldest),
        ),
      );
    const least = amount(finding.runs_without_trace_at_least);
    const runs = least ?? amount(finding.runs_without_trace);
    if (runs)
      notes.push(
        least
          ? countText(
              runs,
              "It did run at least {0} time before that.",
              "It did run at least {0} times before that.",
            )
          : countText(
              runs,
              "It did run {0} time before that.",
              "It did run {0} times before that.",
            ),
      );
  }
  return notes;
}

export function whyNotStory(answer: WhyNotAnswer, speak: Speaker): Story {
  const { id, key, findings, keepDays, limits } = answer;
  const heading = speak.name(id);
  if (answer.problem)
    return problemStory(answer.problem, answer, speak, heading);

  const stopped = findings.some(({ finding }) =>
    ["was_off", "was_not_on", "is_off_now"].includes(String(finding)),
  );
  const rows = fold(findings).flatMap(({ finding, count }): Row[] => {
    const words = findingWords(finding, answer, speak);
    if (!words.length) return [];
    if (count > 1)
      words.push(
        countText(
          count,
          "This happened {0} time. This was the last.",
          "This happened {0} times. This was the last.",
        ),
      );
    const [first, ...more] = words.map((sentence) => speak.say(sentence));

    const runId = text(finding.run_id);
    const at = moment(finding.when);
    const path = text(finding.at_step);
    return [
      {
        text: first,
        more,
        rows: mappings(finding.triggers).map((trigger) =>
          triggerRow(trigger, id, speak, stopped),
        ),
        line: path && runId ? { id, key, path, runId } : undefined,
        run:
          key && runId && at !== undefined ? { id, key, runId, at } : undefined,
        source: source(finding),
      },
    ];
  });

  const notes = [...limitNotes(limits), ...traceNotes(findings, speak)];
  if (answer.leftOut) notes.unshift(leftOutNote(heading));
  if (keepDays !== undefined) notes.push(keepNote(keepDays));
  return { heading, rows, notes };
}
