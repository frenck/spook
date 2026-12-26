import type { Remote } from "../../../connection/session.ts";
import { mapping, mappings } from "../../../protocol/values.ts";
import { type ChangeRow, stepChanges } from "../step-changes.ts";
import { recordedRun, type RecordedVisit, timestamp } from "../trace-data.ts";
import { parallelSibling } from "./parallel.ts";
import type { Variable } from "./scope.ts";

// What the trace says at a pause: the variables that the paused action changed,
// and those that earlier actions changed.
export type Inspection = {
  current: Variable[];
  earlier: { path: string; line: number; variables: Variable[] }[];
};

type Target = {
  domain: "automation" | "script";
  key: string;
  // The line of each action.
  paths: ReadonlyMap<string, number>;
  // As JSON, to tell whether the run has the same configuration.
  config: string;
};

function variable({ label, description, children }: ChangeRow): Variable {
  return {
    name: label,
    value: description,
    ...(children ? { children: children.map(variable) } : {}),
  };
}

// stepChanges searches a path's visits. Avoid repeatedly scanning a long loop
// with no deltas by indexing candidate timestamps once.
function changeTimes(trace: Record<string, unknown>) {
  const times = new Set<number>();
  for (const visit of Object.values(trace).flatMap(mappings)) {
    if (!mapping(visit.changed_variables)) continue;
    if (!Object.keys(visit.changed_variables).length) continue;
    const time = timestamp(visit.timestamp);
    if (time !== undefined) times.add(time);
  }
  return times;
}

// Nothing when the trace does not show for sure that the run waits there.
export async function inspectPause(
  remote: Remote,
  target: Target,
  clean: () => boolean,
  { runId, path }: { runId: string; path: string },
): Promise<Inspection | undefined> {
  const { domain, key, paths } = target;
  if (!clean() || !runId || !paths.has(path)) return;
  // No answer is a pause that could not be verified, like a wrong one.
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
  if (!trace || JSON.stringify(trace.config) !== target.config) return;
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
  const entry: unknown = Array.isArray(visits) ? visits.at(-1) : undefined;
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
  const changed = changeTimes(value.trace);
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
    if (variables?.length) earlier.push({ path: step.path, line, variables });
  }
  return { current, earlier };
}
