import type { Remote } from "../../connection/session.ts";
import { locale, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { isEntityId, mapping, mappings } from "../../protocol/values.ts";
import { homeMoment } from "../home-time.ts";
import type { Recording } from "./recording.ts";
import { oneLine } from "./step-labels.ts";
import {
  type Run,
  runDuration,
  type RunId,
  type Step,
  timestamp,
} from "./trace-data.ts";

type Data = Record<string, unknown>;

// What Spook in Home Assistant adds to a recording. Its texts have no private
// values in them: they were cleaned over there, and are not cleaned again.
type Ending = {
  error?: string;
  errors: Map<string, string>;
  cutOff: boolean;
  replaced: boolean;
  calledBy?: string;
};

const visit = (path: string, time: number) => path + "@" + time;

// The practice home has no answer. The run is as good without it.
export async function runEnding(
  remote: Remote,
  { domain, key, runId }: RunId,
): Promise<Ending | undefined> {
  if (!can(remote, "run.ending")) return;
  const value = await remote.client
    .request("spook/editor/run_ending", {
      domain,
      item_id: key,
      run_id: runId,
    })
    .catch(() => undefined);
  if (!mapping(value)) return;

  const errors = new Map<string, string>();
  for (const entry of Array.isArray(value.errors) ? value.errors : []) {
    if (!mapping(entry)) continue;
    const { path, error } = entry;
    const time = timestamp(entry.step_time);
    if (typeof path === "string" && typeof error === "string" && time)
      errors.set(visit(path, time), error);
  }
  return {
    ...(typeof value.error === "string" && { error: value.error }),
    errors,
    cutOff: value.cut_off === true,
    replaced: value.replaced === true,
    ...(typeof value.called_by === "string" && { calledBy: value.called_by }),
  };
}

export function stepError(ending: Ending | undefined, step: Step) {
  return ending?.errors.get(visit(step.path, step.time));
}

// Per recording, which never changes: every path with a failed step below it.
const pathsAround = new WeakMap<Step[], Set<string>>();

function aroundFailures(steps: Step[]) {
  let around = pathsAround.get(steps);
  if (around) return around;

  around = new Set();
  for (const { failed, path } of steps) {
    if (!failed) continue;
    let end = path.lastIndexOf("/");
    // What is around a path that is in here, is in here too.
    while (end > 0 && !around.has(path.slice(0, end))) {
      around.add(path.slice(0, end));
      end = path.lastIndexOf("/", end - 1);
    }
  }
  pathsAround.set(steps, around);
  return around;
}

// The step where it went wrong. Every step around it has the same error.
export function failedHere(steps: Step[], step: Step) {
  return step.failed && !aroundFailures(steps).has(step.path);
}

// The step that ended the run. One before it can have failed and carried on.
export function fatalStep(steps: Step[]) {
  const failed = steps.filter((step) => failedHere(steps, step));
  return (
    failed.filter(({ outcome }) => outcome === "Failed").at(-1) ?? failed.at(-1)
  );
}

// All that Home Assistant wrote about it, uncleaned. Only read when it is asked
// for, and never kept.
export function fullError(value: unknown, step?: Step) {
  if (!mapping(value)) return;
  const entries = step
    ? rows(value.trace, step.path).filter(
        ({ timestamp: at }) => timestamp(at) === step.time,
      )
    : [];
  const texts = entries.flatMap(({ error, template_errors, result }) => {
    const inTemplates: unknown[] = Array.isArray(template_errors)
      ? template_errors
      : [];
    const stopped = mapping(result) && result.error === true && result.stop;
    return [error, ...inTemplates, stopped];
  });
  const found = [...new Set(texts)].filter(
    (text): text is string => typeof text === "string" && !!text,
  );
  if (found.length) return found.join("\n\n");
  if (typeof value.error === "string") return value.error || undefined;
}

function clean(value: unknown) {
  return typeof value === "string" ? oneLine(value) : undefined;
}

function rows(trace: unknown, path: string) {
  return mapping(trace) ? mappings(trace[path]) : [];
}

// What the recording says of who or what started it, in the words of the home.
function startedBy(
  trace: unknown,
  steps: Step[],
  labels: ReadonlyMap<string, string>,
  nameOf: (id: string) => string | undefined,
) {
  const step = steps.find(({ path }) => /^trigger\/\d+$/.test(path));
  if (!step) return;
  const [entry] = rows(trace, step.path);
  const variables = mapping(entry?.changed_variables)
    ? entry.changed_variables
    : {};
  const trigger = mapping(variables.trigger) ? variables.trigger : {};
  const alias = clean(trigger.alias);
  if (alias) return alias;

  const state = [trigger.to_state, trigger.from_state].find(mapping);
  const attributes = mapping(state?.attributes) ? state.attributes : {};
  const { entity_id: id } = trigger;
  if (isEntityId(id))
    return clean(attributes.friendly_name) || nameOf(id) || id;
  return labels.get(step.path);
}

// A stop in the actions without an error is written that way on purpose.
function endedItself(trace: unknown, steps: Step[]) {
  const last = steps.at(-1);
  if (!last) return false;
  const result = rows(trace, last.path).at(-1)?.result;
  return mapping(result) && "stop" in result && result.error !== true;
}

export type Story = {
  startedBy?: string;
  calledBy?: string;
  endedItself: boolean;
  replaced: boolean;
  conditions: number;
  error?: string;
};

export function runStory(
  value: unknown,
  { config, steps }: { config: Data; steps: Step[] },
  known: {
    labels: ReadonlyMap<string, string>;
    ending: Ending | undefined;
    nameOf: (id: string) => string | undefined;
  },
): Story {
  const { labels, ending, nameOf } = known;
  const trace = mapping(value) ? value.trace : undefined;
  const conditions = config.conditions ?? config.condition;
  const caller = ending?.calledBy;
  return {
    startedBy: startedBy(trace, steps, labels, nameOf),
    calledBy: caller && (nameOf(caller) ?? caller),
    endedItself: endedItself(trace, steps),
    replaced: !!ending?.replaced,
    conditions: Array.isArray(conditions) ? conditions.length : 1,
    error: ending?.error,
  };
}

function start({ run, story, clock }: Recording) {
  const moment = homeMoment(clock, run.start);
  if (story.calledBy) return t("Called by {0} at {1}", story.calledBy, moment);
  return story.startedBy
    ? t("Started by {0} at {1}", story.startedBy, moment)
    : t("Started at {0}", moment);
}

// The line of a step, counted from one. Not every step has one.
type LineOf = (step: Step) => number | undefined;

function stoppedByCondition({ run, steps, story }: Recording, line: LineOf) {
  const refused = steps.filter(({ outcome }) => outcome === "Not passed");
  if (run.outcome === "Conditions not met") {
    const first = refused.find(({ path }) => /^condition\/\d+$/.test(path));
    if (!first || story.conditions < 2) return t("stopped at its condition");
    const number = Number(first.path.split("/")[1]) + 1;
    return t("stopped at condition {0}", number.toLocaleString(locale));
  }

  const last = refused
    .filter(({ path }) => /^(action|sequence)\//.test(path))
    .at(-1);
  const at = last && line(last);
  return at === undefined
    ? t("stopped at a condition in its actions")
    : t("stopped at the condition on line {0}", at.toLocaleString(locale));
}

function failed({ steps, story }: Recording, line: LineOf) {
  const step = fatalStep(steps);
  const at = step && line(step);
  if (at === undefined)
    return story.error
      ? t("failed: {0}", story.error.replace(/[.\s]+$/, ""))
      : t("failed");
  const number = at.toLocaleString(locale);
  return step?.detail === "Wait timed out"
    ? t("gave up waiting on line {0}", number)
    : t("failed on line {0}", number);
}

function end(recording: Recording, line: LineOf): string {
  const { run, story } = recording;
  if (run.failed && run.outcome !== "Recursion blocked")
    return failed(recording, line);
  switch (run.outcome) {
    case "Finished": {
      if (story.endedItself) return t("ended by its own stop action");
      const duration = runDuration(run);
      return duration ? t("finished after {0}", duration) : t("finished");
    }
    case "Conditions not met":
    case "Stopped by a condition":
      return stoppedByCondition(recording, line);
    case "Skipped · already running":
      return t("skipped because an earlier run was still going");
    case "Skipped · run limit reached":
      return t("skipped because too many runs were still going");
    case "Recursion blocked":
      return t("not run because it was called from inside itself");
    case "Cancelled":
      return story.replaced
        ? t("stopped because it started again")
        : t("stopped before it was done");
    case "Aborted":
      return t("stopped before the end");
    case "Running":
      return t("still going when Spook read it");
    case "Cut off":
      return t("cut off because Home Assistant stopped");
    default:
      return t("and Home Assistant did not record how it ended");
  }
}

export function runSentence(recording: Recording, line: LineOf) {
  const { run, clock } = recording;
  if (run.outcome === "Not triggered")
    return t(
      "A trigger looked at a change at {0}, and did not start this.",
      homeMoment(clock, run.start),
    );
  return t("{0}, {1}.", start(recording), end(recording, line));
}

export function settledRun(run: Run, ending: Ending | undefined): Run {
  return ending?.cutOff ? { ...run, outcome: "Cut off" } : run;
}
