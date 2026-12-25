import { mapping, mappings } from "../../protocol/values.ts";
import { type HomeClock, homeFormat } from "../home-time.ts";
import { elapsedDuration } from "./elapsed.ts";
import { durationLabel } from "./presentation.ts";
import { waitDetail } from "./wait-detail.ts";

export type Run = {
  id: string;
  start: number;
  finish?: number;
  outcome: string;
  trigger?: string;
  failed: boolean;
};

export function runDuration(run: Run): string | undefined {
  if (run.finish === undefined) return;
  const elapsed = run.finish - run.start;
  const duration = elapsedDuration(elapsed);
  return duration && durationLabel(duration);
}

export function runTimestamp(home: HomeClock, run: Run) {
  return homeFormat(home, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  }).format(run.start);
}

// The time of day down to the millisecond, to tell visits of a step apart.
export function preciseClock(home: HomeClock) {
  return homeFormat(home, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
}

export type RecordedVisit = { path: string; time: number };

export type RunId = {
  domain: "automation" | "script";
  key: string;
  runId: string;
};

function childRun(value: unknown): RunId | undefined {
  if (!mapping(value)) return;
  const { domain, item_id: key, run_id: runId } = value;
  if (
    (domain === "automation" || domain === "script") &&
    typeof key === "string" &&
    key &&
    typeof runId === "string" &&
    runId
  )
    return { domain, key, runId };
}

export type Step = RecordedVisit & {
  child?: RunId;
  detail?: string;
  outcome: string;
  // The action Home Assistant was asked for. Whether it did anything is not in
  // the recording.
  asked?: string;
  failed: boolean;
};

type Data = Record<string, unknown>;

function source(value: unknown, domain: string, key: string): value is Data {
  return (
    (domain === "script" || domain === "automation") &&
    !!key &&
    mapping(value) &&
    value.domain === domain &&
    value.item_id === key
  );
}

// Several steps can run in one millisecond. Preserve Home Assistant's
// microseconds while sorting occurrences collected from different paths.
export function timestamp(value: unknown) {
  if (typeof value !== "string") return;
  const match =
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d+))?(?:Z|[+-]\d\d:\d\d)$/.exec(
      value,
    );
  if (!match) return;
  const ms = Date.parse(value);
  if (Number.isFinite(ms))
    return ms + Number("0." + (match[1]?.slice(3, 6) || "0"));
}

// A step that ended the run and a condition in the actions that did not pass
// both end a run as aborted. A step keeps its error, a condition clears it.
function abortedBy(trace: Data) {
  const ran = Object.entries(trace)
    .flatMap(([path, entries]) =>
      mappings(entries).map((entry) => ({
        path,
        time: timestamp(entry.timestamp) ?? 0,
        error: typeof entry.error === "string",
      })),
    )
    .sort((a, b) => a.time - b.time);
  const last = ran.at(-1);
  if (!last) return;

  // Branches that run at the same time wait for each other. The error is on the
  // step around them then.
  return last.error ||
    ran.some(({ path, error }) => error && last.path.startsWith(path + "/"))
    ? "error"
    : "condition";
}

function status(run: Data) {
  if (run.not_triggered === true)
    return { outcome: "Not triggered", failed: false };
  // Spook says this of a run from before Home Assistant started.
  if (run.cut_off === true) return { outcome: "Cut off", failed: false };
  if (run.script_execution === "disallowed_recursion_detected")
    return { outcome: "Recursion blocked", failed: true };
  if (
    typeof run.error === "string" ||
    run.failed === true ||
    run.script_execution === "error"
  )
    return { outcome: "Failed", failed: true };
  if (run.state === "running") return { outcome: "Running", failed: false };
  switch (run.script_execution) {
    case "finished":
      return { outcome: "Finished", failed: false };
    case "failed_conditions":
      return { outcome: "Conditions not met", failed: false };
    case "not_triggered":
      return { outcome: "Not triggered", failed: false };
    case "cancelled":
      return { outcome: "Cancelled", failed: false };
    case "aborted": {
      const by =
        run.by_condition === true
          ? "condition"
          : mapping(run.trace) && abortedBy(run.trace);
      if (by === "error") return { outcome: "Failed", failed: true };
      return {
        outcome: by ? "Stopped by a condition" : "Aborted",
        failed: false,
      };
    }
    case "failed_single":
      return { outcome: "Skipped · already running", failed: false };
    case "failed_max_runs":
      return { outcome: "Skipped · run limit reached", failed: false };
    default:
      return { outcome: "Unknown outcome", failed: false };
  }
}

// Trigger descriptions can include arbitrary payloads, including messages.
function triggerLabel(value: unknown) {
  if (typeof value !== "string") return;
  if (
    /^(?:(?:numeric )?state of |time set in )[a-z0-9_]+\.[a-z0-9_]+$/.test(
      value,
    ) ||
    /^(?:time(?: pattern)?|Home Assistant (?:starting|stopping)|webhook|event '[a-z0-9_.-]+')$/.test(
      value,
    ) ||
    /^sun event (?:sunrise|sunset|noon|midnight|dawn|dusk)$/.test(value)
  )
    return value;
}

export function runs(value: unknown, domain: string, key: string): Run[] {
  if (!Array.isArray(value)) return [];
  const result: Run[] = [];
  for (const entry of value) {
    if (
      !source(entry, domain, key) ||
      typeof entry.run_id !== "string" ||
      !entry.run_id ||
      !mapping(entry.timestamp)
    )
      continue;
    const start = timestamp(entry.timestamp.start);
    const finish = timestamp(entry.timestamp.finish);
    if (start === undefined) continue;
    const trigger = triggerLabel(entry.trigger);
    result.push({
      id: entry.run_id,
      start,
      ...status(entry),
      ...(finish !== undefined && finish >= start && { finish }),
      ...(trigger && { trigger }),
    });
  }
  return result.sort((a, b) => b.start - a.start);
}

function decision(entry: Data): string {
  const result = mapping(entry.result) ? entry.result : {};
  if (typeof entry.error === "string" || result.error === true) return "Failed";
  if (Array.isArray(entry.template_errors) && entry.template_errors.length)
    return "Template error";
  if (result.enabled === false) return "Disabled";
  if (
    result.timeout === true ||
    (mapping(result.wait) &&
      result.wait.completed === false &&
      result.wait.remaining === 0)
  )
    return "Timed out";
  if (result.choice === "then") return "Then branch";
  if (result.choice === "else") return "Else branch";
  if (result.choice === "default") return "Default branch";
  if (
    typeof result.choice === "number" &&
    Number.isSafeInteger(result.choice) &&
    result.choice >= 0
  )
    return "Choice " + (result.choice + 1);
  if (typeof result.result === "boolean")
    return result.result ? "Passed" : "Not passed";
  if (typeof entry.path === "string" && /^trigger\/\d+$/.test(entry.path))
    return "Triggered";
  if (mapping(result.params)) return "Asked";
  return "Recorded";
}

function askedFor(result: unknown) {
  const params = mapping(result) && result.params;
  if (!mapping(params)) return;
  const name = [params.domain, params.service].join(".");
  if (/^[a-z0-9_]+\.[a-z0-9_]+$/.test(name)) return name;
}

function isNumber(value: unknown): value is number {
  return Number.isFinite(value);
}

function comparison(value: unknown, path: string) {
  if (!mapping(value) || typeof value.result !== "boolean") return;
  const entityCheck = /(?:^|\/)entity_id\/\d+$/.test(path);
  // Home Assistant records a cutoff timestamp only after a state matched.
  // wanted_state can be just the last alternative checked, or a helper's
  // private value. Never show it as the sole requirement.
  if (
    entityCheck &&
    "state" in value &&
    !("wanted_state_above" in value) &&
    !("wanted_state_below" in value)
  ) {
    const state =
      typeof value.state === "string" &&
      ["on", "off", "unknown", "unavailable"].includes(value.state)
        ? "Value " + value.state
        : undefined;
    if ("duration" in value) {
      if ("wanted_state" in value || timestamp(value.duration) === undefined)
        return;
      const reason = value.result
        ? "State matched for the required duration"
        : "State matched, but not for long enough";
      return state ? state + " · " + reason : reason;
    }
    if ("wanted_state" in value) return state;
    if (isNumber(value.state)) return "Value " + value.state;
  }
  if (!isNumber(value.state)) return;
  const limits = [];
  if (isNumber(value.wanted_state_above))
    limits.push("above " + value.wanted_state_above);
  if (isNumber(value.wanted_state_below))
    limits.push("below " + value.wanted_state_below);
  if (limits.length)
    return "Value " + value.state + " · expected " + limits.join(" and ");
}

export function recordedRun(
  value: unknown,
  domain: string,
  key: string,
  id: string,
  inspect?: (step: Step, variables: unknown, config: Data) => void,
): { config: Data; steps: Step[] } | undefined {
  if (
    !source(value, domain, key) ||
    !id ||
    value.run_id !== id ||
    !mapping(value.config) ||
    !mapping(value.trace)
  )
    return;
  const config = { ...value.config };
  if (domain === "automation") {
    if (config.id !== undefined && config.id !== key) return;
    delete config.id;
  }
  const steps: Step[] = [];
  for (const [path, entries] of Object.entries(value.trace)) {
    if (
      !Array.isArray(entries) ||
      !path ||
      !/^[a-z0-9_]+(?:\/[a-z0-9_]+)*$/.test(path)
    )
      continue;
    for (const entry of entries) {
      if (!mapping(entry) || entry.path !== path) continue;
      const time = timestamp(entry.timestamp);
      if (time === undefined) continue;
      const outcome = decision(entry);
      const detail = waitDetail(entry.result) ?? comparison(entry.result, path);
      const child = childRun(entry.child_id);
      const asked = outcome === "Asked" && askedFor(entry.result);
      const step = {
        path,
        time,
        outcome,
        ...(detail && { detail }),
        ...(child && { child }),
        ...(asked && { asked }),
        failed: outcome === "Failed" || outcome === "Template error",
      };
      steps.push(step);
      inspect?.(step, entry.changed_variables, config);
    }
  }
  return { config, steps: steps.sort((a, b) => a.time - b.time) };
}

// Open a run where it went wrong. Without a failure, its last step tells how
// far the run got.
export function initialStep(steps: Step[]) {
  const failed = steps.findIndex((step) => step.failed);
  return failed >= 0 ? failed : Math.max(0, steps.length - 1);
}
