import { t } from "../../../i18n.ts";
import { parallelSibling } from "./parallel.ts";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import { editorAPI } from "../../drafts/api.ts";
import { parseDraft, type Draft } from "../../drafts/draft.ts";
import { stepChanges, type ChangeRow } from "../step-changes.ts";
import { recordedRun, timestamp, type RecordedVisit } from "../trace-data.ts";
import { traceRanges } from "../trace-paths.ts";
import type { Variable } from "./scope.ts";

type Domain = "automation" | "script";

function variable({ label, description, children }: ChangeRow): Variable {
  return {
    name: label,
    value: description,
    ...(children ? { children: children.map(variable) } : {}),
  };
}
type Inspection = {
  current: Variable[];
  earlier: { path: string; line: number; variables: Variable[] }[];
};

// One that is still empty, like an else: with nothing below it, has no steps.
function list(value: unknown) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

// A breakpoint belongs to a script action. Conditions inside an if or
// choose and data mappings also have trace paths, but cannot pause here.
function actionLines(
  text: string,
  domain: Domain,
  config: Record<string, unknown>,
) {
  const paths: string[] = [];
  function walk(prefix: string, steps: unknown): boolean {
    for (const [index, step] of list(steps).entries()) {
      if (!mapping(step)) return false;
      const path = prefix + "/" + index;
      paths.push(path);
      for (const [i, branch] of list(step.parallel).entries()) {
        const actions =
          mapping(branch) && Object.hasOwn(branch, "sequence")
            ? branch.sequence
            : branch;
        if (!walk(path + "/parallel/" + i + "/sequence", actions)) return false;
      }
      for (const field of ["then", "else", "default", "sequence"])
        if (!walk(path + "/" + field, step[field])) return false;
      if (
        mapping(step.repeat) &&
        !walk(path + "/repeat/sequence", step.repeat.sequence)
      )
        return false;
      for (const [i, choice] of list(step.choose).entries())
        if (
          !mapping(choice) ||
          !walk(path + "/choose/" + i + "/sequence", choice.sequence)
        )
          return false;
    }
    return true;
  }
  if (
    domain === "script"
      ? !walk("sequence", config.sequence)
      : !walk("action", config.actions ?? config.action)
  )
    return t(
      "The debugger could not identify each action. Check the action list in Problems.",
    );
  if (!paths.length)
    return t(
      "There are no actions to pause on. Add an action and save before debugging.",
    );
  const ranges = traceRanges(text, domain, paths);
  if (ranges.size !== paths.length)
    return t(
      "The debugger could not map every action to the saved YAML. Put each action on its own line.",
    );
  const lines = new Map<string, number>();
  let line = 1,
    offset = 0;
  for (const [path, { start }] of [...ranges].sort(
    (a, b) => a[1].start - b[1].start,
  )) {
    const before = line;
    while (offset < start) if (text[offset++] === "\n") line++;
    // Two actions on a single flow-style line are ambiguous in the gutter.
    if (lines.size && line === before)
      return t(
        "Several actions share a line. Put each action on its own line and save before debugging.",
      );
    lines.set(path, line);
  }
  return lines;
}

export type DebugProblem = {
  message: string;
  action?: "save" | "runs" | "compare" | "resolve" | "open";
};

export async function debugSource(
  remote: Remote,
  draft: Draft,
  text: string,
  report?: (problem: DebugProblem) => void,
  dirty = false,
) {
  function reject(message: string, action?: DebugProblem["action"]) {
    report?.({ message, action });
    return undefined;
  }
  const { kind: domain, key, revision, ref } = draft;
  function clean() {
    return (
      draft.home === remote.home &&
      draft.ref === ref &&
      draft.revision === revision &&
      !draft.busy &&
      !draft.accessIssue &&
      !draft.conflict &&
      !draft.snapshot &&
      draft.text === text &&
      draft.fileText === text
    );
  }
  if (domain === "dashboard" || domain === "scene")
    return reject(
      t("Live debugging is available for automations and scripts."),
      "open",
    );
  if (draft.home !== remote.home)
    return reject(
      t(
        "This draft belongs to another home. Reconnect to its home before debugging.",
      ),
    );
  if (draft.busy)
    return reject(
      t(
        "This draft is busy. Wait for the current operation to finish and try again.",
      ),
    );
  if (draft.accessIssue)
    return reject(
      t(
        "This draft is no longer available at its saved address. Open the current item from Home Assistant.",
      ),
      "open",
    );
  if (draft.conflict)
    return reject(
      t(
        "The saved version changed. Resolve the conflicting edits before debugging.",
      ),
      "resolve",
    );
  if (draft.isNew)
    return reject(
      domain === "script"
        ? t("Save this new script to Home Assistant before debugging.")
        : t("Save this new automation to Home Assistant before debugging."),
      "save",
    );
  if (!key || !revision)
    return reject(
      t("This draft has no saved revision. Reopen it from Home Assistant."),
      "open",
    );
  if (dirty || !clean())
    return reject(
      t(
        "The debugger follows the version running in Home Assistant. Save your local edits first.",
      ),
      "save",
    );
  let config;
  try {
    config = parseDraft(text, domain);
  } catch {
    return reject(
      t(
        "The debugger could not read this YAML. Check Problems and fix the draft before debugging.",
      ),
    );
  }
  try {
    if (Object.hasOwn(config, "use_blueprint"))
      return reject(
        t(
          "Blueprint instances run generated actions. Inspect a recorded run to see what happened.",
        ),
        "runs",
      );
    if (mapping(config.trace) && Number(config.trace.stored_traces) === 0)
      return reject(
        t(
          "Trace storage is disabled. Set trace.stored_traces to a positive number and save before debugging.",
        ),
      );
    const mapped = actionLines(text, domain, config);
    if (typeof mapped === "string") return reject(mapped, "runs");
    const paths = mapped;
    const api = editorAPI(
      () => remote,
      async () => undefined,
    );
    const saved = await draft.remote(api);
    // Mapping order matters for variables that use earlier bindings.
    const expected = JSON.stringify(config);
    if (!clean())
      return reject(
        t(
          "The draft changed while checking it. Review your edits and try again.",
        ),
      );
    if (saved.ownership !== "managed")
      return reject(
        t("Live debugging requires a UI-managed automation or script."),
        "open",
      );
    if (
      saved.revision !== revision ||
      JSON.stringify(saved.config) !== expected
    )
      return reject(
        t(
          "The saved version in Home Assistant differs from this draft. Compare the versions before debugging.",
        ),
        "compare",
      );

    async function inspect(
      runId: string,
      path: string,
    ): Promise<Inspection | undefined> {
      if (!clean() || !runId || !paths.has(path)) return;
      const value = await remote.client
        .request("trace/get", { domain, item_id: key, run_id: runId })
        .catch(() => undefined);
      if (
        !clean() ||
        !mapping(value) ||
        value.state !== "running" ||
        !mapping(value.trace) ||
        value.blueprint_inputs != null
      )
        return;
      const trace = recordedRun(value, domain, key, runId);
      if (!trace || JSON.stringify(trace.config) !== expected) return;
      // last_step is the last distinct dictionary key. On a loop revisit
      // the most recent entry can belong to an earlier key.
      // Sibling branches can advance while this branch is paused. Verify
      // its own latest visit and never attribute another branch's changes.
      const parallel = path.includes("/parallel/");
      const steps = parallel
        ? trace.steps.filter((step) => !parallelSibling(path, step.path))
        : trace.steps;
      const last = steps.at(-1);
      const visits = value.trace[path];
      const entry = Array.isArray(visits) ? visits.at(-1) : undefined;
      if (
        !last ||
        last.path !== path ||
        steps.at(-2)?.time === last.time ||
        !mapping(entry) ||
        entry.path !== path ||
        timestamp(entry.timestamp) !== last.time ||
        entry.result !== undefined ||
        entry.error !== undefined ||
        entry.child_id !== undefined
      )
        return;
      const source = { domain, key, run: { id: runId } };
      const budget = { remaining: 500 };
      const changes = (step: RecordedVisit) =>
        stepChanges(value, source, step, budget)?.map(variable);
      const current = changes(last);
      if (!current) return;

      // Earlier visits can belong to a different iteration or scope. Keep
      // their changes separate and omit visits whose order is ambiguous.
      const earlier: Inspection["earlier"] = [];
      // stepChanges searches a path's visits. Avoid repeatedly scanning a
      // long loop with no deltas by indexing candidate timestamps once.
      const changed = new Set<number>();
      for (const entries of Object.values(value.trace)) {
        if (!Array.isArray(entries)) continue;
        for (const visit of entries) {
          if (!mapping(visit) || !mapping(visit.changed_variables)) continue;
          if (!Object.keys(visit.changed_variables).length) continue;
          const time = timestamp(visit.timestamp);
          if (time !== undefined) changed.add(time);
        }
      }
      for (let i = steps.length - 2; i >= 0 && earlier.length < 20; i--) {
        const step = steps[i];
        const line = paths.get(step.path);
        if (
          !line ||
          !changed.has(step.time) ||
          steps[i - 1]?.time === step.time ||
          steps[i + 1].time === step.time
        )
          continue;
        const variables = changes(step);
        if (variables?.length)
          earlier.push({ path: step.path, line, variables });
      }
      return { current, earlier };
    }
    return { domain, key, paths, inspect };
  } catch {
    return reject(
      t(
        "Could not verify the saved version. Check the Home Assistant connection and reopen the item.",
      ),
      "open",
    );
  }
}
