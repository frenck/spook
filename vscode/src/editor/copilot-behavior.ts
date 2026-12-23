import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";
import { automationSlots } from "./automations/automation-rows.ts";
import { actionName } from "./completion/action-position.ts";
import {
  type ConfigurationDocument,
  configurationYaml,
  documentSections,
  sectionMapping,
} from "./configuration/sections.ts";
import { duration, validKeys } from "./live/state-config.ts";

const unavailable = (reason: string) => ({
  status: "unavailable" as const,
  reason,
});
const noAutomation = unavailable(
  "Place the cursor inside one explicit automation. Use valid YAML without aliases or blueprint expansion.",
);
const concurrency = {
  single: "Ignore the new trigger while the current run is active.",
  restart:
    "Stop the active run and begin again. Later steps from the old run can be skipped.",
  queued: "Queue the next run behind the current run if capacity permits.",
  parallel: "Start an independent overlapping run if capacity permits.",
  unknown: "Cannot determine the concurrency mode.",
};

function mode(row: YAMLMap) {
  if (!row.has("mode")) return "single";
  const value = row.get("mode");
  return value === "single" ||
    value === "restart" ||
    value === "queued" ||
    value === "parallel"
    ? value
    : "unknown";
}

function field(row: YAMLMap, key: string) {
  return row.get(key + "s", true) ?? row.get(key, true);
}

type Source = string | ConfigurationDocument;

export type AutomationRow = { start: number; end: number; row: YAMLMap };

// Undefined when the YAML cannot be read, which is not the same as no
// automations: somebody halfway through a line still has theirs.
export function readAutomations(
  source: Source,
  domain?: string,
): AutomationRow[] | undefined {
  const doc =
    typeof source === "string" ? { getText: () => source, version: 0 } : source;
  const text = doc.getText();
  if (domain && !["automation", "homeassistant", "packages"].includes(domain))
    return [];
  if (text.length > 1_000_000) return;
  if (!text.trim()) return [];
  // The parser may exhaust its stack before emitting diagnostics on hostile
  // flow collections. Keep failed analysis separate from other editor checks.
  try {
    const tree = configurationYaml(doc);
    if (tree.errors.length) return;
    const root = tree.contents;
    const direct =
      isSeq(root) ||
      (isMap(root) && field(root, "trigger") && field(root, "action"));
    return documentSections(doc, domain ?? (direct ? "automation" : undefined))
      .filter((s) => s.kind === "automation")
      .map((s) => ({ start: s.start, end: s.end, row: sectionMapping(s)! }));
  } catch {
    return;
  }
}

function automations(source: Source, domain?: string) {
  return readAutomations(source, domain) ?? [];
}

function explicit(row: YAMLMap) {
  for (const key of ["trigger", "action", "condition"]) {
    if (row.has(key) && row.has(key + "s")) return false;
    const value = field(row, key);
    if (!value && key === "condition") continue;
    if (
      !isMap(value) &&
      !isSeq(value) &&
      !(key === "condition" && isScalar(value))
    )
      return false;
  }
  let ok = !row.has("use_blueprint");
  // Never resolve YAML aliases or expand includes, even inside action data.
  visit(row, {
    Value(_, node, path) {
      if (node.tag || node.anchor || path.length > 64) {
        ok = false;
        return visit.BREAK;
      }
    },
    Alias() {
      ok = false;
      return visit.BREAK;
    },
  });
  return ok;
}

// Only the signature comparison stays local. Never emit field names from the
// input, IDs, numeric thresholds, action payloads or template expressions.
// What a note of a trigger, condition or step says changes nothing it does.
function signature(value: unknown, rows: Set<YAMLMap>): unknown {
  if (isScalar(value))
    return ["scalar", typeof value.value, String(value.value)];
  if (isSeq(value))
    return ["list", value.items.map((item) => signature(item, rows))];
  if (isMap(value))
    return [
      "map",
      value.items
        .filter(
          ({ key }) =>
            !(rows.has(value) && isScalar(key) && key.value === "note"),
        )
        .map(({ key, value }) => [
          signature(key, rows),
          signature(value, rows),
        ]),
    ];
  return null;
}

function facts(row: YAMLMap) {
  const groups = {
    triggers: [] as unknown[],
    conditions: [] as unknown[],
    actions: [] as unknown[],
    timing: [] as unknown[],
    thresholds: [] as unknown[],
    targets: [] as unknown[],
    variables: [] as unknown[],
    limits: [] as unknown[],
  };
  const slots = [...automationSlots(row, "automation")];
  const rows = new Set(slots.map(([, map]) => map));
  for (const key of ["trigger", "condition", "action"] as const) {
    const value = field(row, key);
    if (value)
      groups[`${key}s`] = (isSeq(value) ? value.items : [value]).map((item) =>
        signature(item, rows),
      );
  }
  const collect = (group: unknown[], map: YAMLMap, keys: string[]) => {
    for (const key of keys)
      if (map.has(key)) group.push([key, signature(map.get(key, true), rows)]);
  };
  collect(groups.variables, row, ["variables", "trigger_variables"]);
  collect(groups.limits, row, ["max", "initial_state"]);
  for (const [scope, map] of slots) {
    if (scope === "trigger" || scope === "condition") {
      collect(groups.thresholds, map, ["above", "below"]);
      collect(groups.timing, map, ["for"]);
    }
    if (scope === "step") {
      collect(groups.timing, map, ["delay", "timeout", "continue_on_timeout"]);
      collect(groups.targets, map, ["target", "entity_id"]);
    }
  }
  return groups;
}

type Change = {
  kind: keyof ReturnType<typeof facts> | "id" | "mode";
  before: number | string;
  after: number | string;
};

export function behaviorDiff(
  before: Source,
  after: Source,
  offset = 0,
  domain?: string,
) {
  const previous = automations(before, domain);
  const old = previous.find((s) => offset >= s.start && offset <= s.end)?.row;
  if (!old || !explicit(old)) return noAutomation;
  const proposed = automations(after, domain);
  const id = old.get("id");
  let next: YAMLMap | undefined;
  if (previous.length === 1 && proposed.length === 1) next = proposed[0].row;
  else if (
    (typeof id === "string" || typeof id === "number") &&
    String(id).trim() &&
    previous.filter((s) => s.row.get("id") === id).length === 1
  ) {
    const matches = proposed.filter((s) => s.row.get("id") === id);
    if (matches.length === 1) next = matches[0].row;
  }
  if (!next || !explicit(next))
    return unavailable(
      "Cannot match a single proposed automation. Preserve a unique ID in multi-automation files.",
    );
  const changes: Change[] = [];
  if (old.get("id") !== next.get("id"))
    changes.push({
      kind: "id",
      before: old.has("id") ? "present" : "absent",
      after: next.has("id") ? "present" : "absent",
    });
  if (
    mode(old) !== mode(next) ||
    (mode(old) === "unknown" && old.get("mode") !== next.get("mode"))
  )
    changes.push({ kind: "mode", before: mode(old), after: mode(next) });
  const a = facts(old),
    b = facts(next);
  for (const kind of Object.keys(a) as (keyof typeof a)[]) {
    if (JSON.stringify(a[kind]) !== JSON.stringify(b[kind]))
      changes.push({ kind, before: a[kind].length, after: b[kind].length });
  }
  return {
    status: "ok" as const,
    scope:
      "Structural comparison of one automation. Equal counts can hide modified or reordered items. No live checks, template evaluation or proof of equivalent behavior.",
    changes,
  };
}

function seconds(value: unknown) {
  const parsed = duration(value);
  if (typeof parsed === "number") return parsed;
  if (typeof parsed === "string") {
    const [hours, minutes, seconds = 0] = parsed.split(":").map(Number);
    return hours * 3600 + minutes * 60 + seconds;
  }
  if (parsed)
    return (
      (parsed.days ?? 0) * 86400 +
      (parsed.hours ?? 0) * 3600 +
      (parsed.minutes ?? 0) * 60 +
      (parsed.seconds ?? 0) +
      (parsed.milliseconds ?? 0) / 1000
    );
}

export const maxScenarioSeconds = 7 * 24 * 60 * 60;

export function automationScenario(
  text: string,
  offset: number,
  input: unknown,
  domain?: string,
) {
  if (
    !input ||
    typeof input !== "object" ||
    !("event" in input) ||
    Object.keys(input).some((k) => k !== "event" && k !== "elapsedSeconds")
  )
    return unavailable("Choose a scenario event.");
  const { event } = input;
  const elapsed = "elapsedSeconds" in input ? input.elapsedSeconds : undefined;
  if (
    (event !== "restart" && event !== "reload" && event !== "retrigger") ||
    (elapsed !== undefined &&
      (typeof elapsed !== "number" ||
        !Number.isInteger(elapsed) ||
        elapsed < 0 ||
        elapsed > maxScenarioSeconds))
  )
    return unavailable(
      "Choose restart, reload or retrigger and optionally 0 to 604800 elapsed seconds.",
    );
  const model = scenarioModel(text, offset, domain);
  return model.status === "ok" ? projectScenario(model, event, elapsed) : model;
}

// Compile once for the interactive simulation. Retain only structural timing
// data, never the source, action arguments, identifiers or parsed YAML.
export function scenarioModel(text: string, offset: number, domain?: string) {
  const row = automations(text, domain).find(
    (s) => offset >= s.start && offset <= s.end,
  )?.row;
  return row ? rowScenario(row) : noAutomation;
}

export function rowScenario(row: YAMLMap) {
  if (!explicit(row)) return noAutomation;
  const triggers = field(row, "trigger");
  const trigger =
    isSeq(triggers) && triggers.items.length === 1
      ? triggers.items[0]
      : triggers;
  if (
    !isMap(trigger) ||
    trigger.has("triggers") ||
    (trigger.has("enabled") && trigger.get("enabled") !== true) ||
    trigger.has("trigger") === trigger.has("platform")
  )
    return unavailable("Select an automation with one enabled trigger.");
  const platform = trigger.get("trigger") ?? trigger.get("platform");
  if (typeof platform !== "string" || !platform.trim()) return noAutomation;
  const hold = trigger.has("for") ? seconds(trigger.get("for", true)) : 0;
  if (
    hold === undefined ||
    (trigger.has("for") &&
      !["state", "numeric_state", "template"].includes(platform))
  )
    return unavailable(
      "Cannot model this trigger hold. Use a static state, numeric state or template duration.",
    );
  const actions = field(row, "action");
  const steps = isSeq(actions) ? actions.items : [actions];
  if (!steps.length || steps.length > 100)
    return unavailable("Choose an automation with 1 to 100 top-level actions.");
  const policy = mode(row);
  if (policy === "unknown")
    return unavailable("Choose a supported automation mode.");
  let durationSeconds = 0;
  const delays: { step: number; from: number; until: number }[] = [];
  let stoppedAt: number | undefined;
  for (const [index, step] of steps.entries()) {
    if (isMap(step)) {
      if (step.has("delay") && validKeys(step, ["delay"])) {
        const length = seconds(step.get("delay", true));
        if (length !== undefined) {
          delays.push({
            step: index + 1,
            from: durationSeconds,
            until: durationSeconds + length,
          });
          durationSeconds += length;
          continue;
        }
      } else if (
        step.has("action") !== step.has("service") &&
        actionName(step) &&
        validKeys(step, [
          "action",
          "service",
          "target",
          "data",
          "data_template",
          "entity_id",
          "response_variable",
          "continue_on_error",
        ])
      )
        continue;
    }
    stoppedAt = index + 1;
    break;
  }
  return {
    status: "ok",
    hold,
    policy,
    durationSeconds,
    delays,
    stoppedAt,
    actionCount: steps.length,
  } as const;
}

export type ScenarioModel = Extract<
  ReturnType<typeof rowScenario>,
  { status: "ok" }
>;
export type ScenarioEvent = "restart" | "reload" | "retrigger";
export function projectScenario(
  model: ScenarioModel,
  event: ScenarioEvent,
  elapsed?: number,
) {
  const { hold, policy, stoppedAt, actionCount } = model;
  const start = event === "retrigger" ? 0 : hold;
  const time = start + model.durationSeconds;
  const delays = model.delays.map(({ step, from, until }) => ({
    step,
    from: start + from,
    until: start + until,
  }));
  const first = delays.find((d) => d.until > d.from);
  const at = Math.min(
    maxScenarioSeconds,
    elapsed ?? (start > 0 ? start / 2 : first ? first.until / 2 : 0),
  );
  const delay = delays.find((d) => d.from <= at && at < d.until);
  const summary = {
    status: "ok" as const,
    scope:
      "Hypothetical only. Assumes an enabled automation, passing conditions, one initial run and successful instantaneous service calls. No state reads, templates, service calls or live execution. Exact boundary ordering may vary.",
    event,
    elapsedSeconds: at,
    mode: policy,
    origin:
      event === "retrigger"
        ? "First trigger fired. The second trigger fires at elapsedSeconds."
        : "Qualifying event before any trigger hold.",
    triggerHoldSeconds: hold,
    // At most eight relative intervals. Do not copy action data or targets.
    delays: delays.slice(0, 8),
    moreDelays: delays.length > 8,
    ...(stoppedAt && { unsupportedStep: stoppedAt }),
  };
  if (at < start)
    return {
      ...summary,
      phase: "trigger hold" as const,
      outcomeCode: "cancelHold" as const,
      remainingSeconds: start - at,
      outcome:
        "Restart or reload cancels the pending hold. The original deadline is lost. A new qualifying event may start another hold.",
    };
  if (delay)
    return {
      ...summary,
      phase: "delay" as const,
      outcomeCode: event === "retrigger" ? policy : ("interrupt" as const),
      step: delay.step,
      remainingSeconds: delay.until - at,
      laterActions: actionCount - delay.step,
      ...(event === "retrigger" &&
        !stoppedAt && {
          firstRun: policy === "restart" ? "interrupted" : "continues",
          // For queued and parallel runs assume capacity is available.
          ...(policy !== "single" && {
            secondRunIfAdmitted: {
              startSeconds: policy === "queued" ? time : at,
              finishSeconds: (policy === "queued" ? time : at) + time,
            },
          }),
        }),
      outcome:
        event === "retrigger"
          ? concurrency[policy]
          : "The active run is interrupted. Remaining actions, including possible cleanup, do not resume automatically.",
    };
  if (stoppedAt)
    return {
      ...summary,
      phase: "unknown" as const,
      outcomeCode: "unsupported" as const,
      outcome:
        "The simulation reaches an unsupported step. The run may or may not still be active.",
      ...(event === "retrigger" && { ifActive: concurrency[policy] }),
    };
  return {
    ...summary,
    phase: "complete" as const,
    outcomeCode:
      event === "retrigger" ? ("newRun" as const) : ("finished" as const),
    completionSeconds: time,
    outcome:
      event === "retrigger"
        ? "The first run has completed under these assumptions. The new trigger can start another run."
        : "There is no pending run to interrupt under these assumptions. Startup events and device effects are outside this model.",
  };
}
