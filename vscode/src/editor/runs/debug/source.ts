import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import { editorAPI } from "../../drafts/api.ts";
import { parseDraft, type Draft } from "../../drafts/draft.ts";
import { stepChanges } from "../step-changes.ts";
import { recordedRun, timestamp } from "../trace-data.ts";
import { traceRanges } from "../trace-paths.ts";

type Domain = "automation" | "script";
type Variable = { name: string; value: string };

function list(value: unknown) {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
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
      // Continue and stop affect a whole run, not a single parallel branch.
      if (!mapping(step) || Object.hasOwn(step, "parallel")) return false;
      const path = prefix + "/" + index;
      paths.push(path);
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
    return;
  if (!paths.length) return;
  const ranges = traceRanges(text, domain, paths);
  if (ranges.size !== paths.length) return;
  const lines = new Map<string, number>();
  let line = 1,
    offset = 0;
  for (const [path, { start }] of [...ranges].sort(
    (a, b) => a[1].start - b[1].start,
  )) {
    const before = line;
    while (offset < start) if (text[offset++] === "\n") line++;
    // Two actions on a single flow-style line are ambiguous in the gutter.
    if (lines.size && line === before) return;
    lines.set(path, line);
  }
  return lines;
}

export async function debugSource(remote: Remote, draft: Draft, text: string) {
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
  if (domain === "dashboard" || !key || !revision || draft.isNew || !clean())
    return;
  try {
    const config = parseDraft(text, domain);
    if (
      Object.hasOwn(config, "use_blueprint") ||
      (mapping(config.trace) && Number(config.trace.stored_traces) === 0)
    )
      return;
    const paths = actionLines(text, domain, config);
    if (!paths) return;
    const api = editorAPI(
      () => remote,
      async () => undefined,
    );
    const saved = await draft.remote(api);
    // Mapping order matters for variables that use earlier bindings.
    const expected = JSON.stringify(config);
    if (
      !clean() ||
      saved.ownership !== "managed" ||
      saved.revision !== revision ||
      JSON.stringify(saved.config) !== expected
    )
      return;

    async function inspect(
      runId: string,
      path: string,
    ): Promise<Variable[] | undefined> {
      if (!clean() || !runId || !paths?.has(path)) return;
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
      const last = trace.steps.at(-1);
      const visits = value.trace[path];
      const entry = Array.isArray(visits) ? visits.at(-1) : undefined;
      if (
        !last ||
        last.path !== path ||
        trace.steps.at(-2)?.time === last.time ||
        !mapping(entry) ||
        entry.path !== path ||
        timestamp(entry.timestamp) !== last.time ||
        entry.result !== undefined ||
        entry.error !== undefined ||
        entry.child_id !== undefined
      )
        return;
      return stepChanges(value, { domain, key, run: { id: runId } }, last)?.map(
        ({ label, description }) => ({ name: label, value: description }),
      );
    }
    return { domain, key, paths, inspect };
  } catch {
    return;
  }
}
