import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { editorAPI } from "../../drafts/api.ts";
import { type Draft, parseDraft } from "../../drafts/draft.ts";
import { listOf } from "../list-of.ts";
import { traceRanges } from "../trace-paths.ts";
import { inspectPause } from "./inspect-pause.ts";

type Domain = "automation" | "script";

// A breakpoint belongs to a script action. Conditions inside an if or
// choose and data mappings also have trace paths, but cannot pause here.
function actionLines(
  text: string,
  domain: Domain,
  config: Record<string, unknown>,
) {
  const paths: string[] = [];
  function walk(prefix: string, steps: unknown): boolean {
    for (const [index, step] of listOf(steps).entries()) {
      if (!mapping(step)) return false;
      const path = prefix + "/" + index;
      paths.push(path);
      for (const [i, branch] of listOf(step.parallel).entries()) {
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
      for (const [i, choice] of listOf(step.choose).entries())
        if (
          !mapping(choice) ||
          !walk(path + "/choose/" + i + "/sequence", choice.sequence)
        )
          return false;
    }
    return true;
  }
  const complete =
    domain === "script"
      ? walk("sequence", config.sequence)
      : walk("action", config.actions ?? config.action);
  if (!complete)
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
  let line = 1;
  let offset = 0;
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

// Why this draft is not what Home Assistant runs now.
function draftProblem(
  remote: Remote,
  draft: Draft,
  domain: Domain,
): DebugProblem | undefined {
  if (draft.home !== remote.home)
    return {
      message: t(
        "This draft belongs to another home. Reconnect to its home before debugging.",
      ),
    };
  if (draft.busy)
    return {
      message: t(
        "This draft is busy. Wait for the current operation to finish and try again.",
      ),
    };
  if (draft.accessIssue)
    return {
      message: t(
        "This draft is no longer available at its saved address. Open the current item from Home Assistant.",
      ),
      action: "open",
    };
  if (draft.conflict)
    return {
      message: t(
        "The saved version changed. Resolve the conflicting edits before debugging.",
      ),
      action: "resolve",
    };
  if (draft.isNew)
    return {
      message:
        domain === "script"
          ? t("Save this new script to Home Assistant before debugging.")
          : t("Save this new automation to Home Assistant before debugging."),
      action: "save",
    };
}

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
  const problem = draftProblem(remote, draft, domain);
  if (problem) return reject(problem.message, problem.action);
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
    const paths = actionLines(text, domain, config);
    if (typeof paths === "string") return reject(paths, "runs");
    const api = editorAPI(
      () => remote,
      () => Promise.resolve(undefined),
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

    const target = { domain, key, paths, config: expected };
    return {
      domain,
      key,
      paths,
      inspect: (runId: string, path: string) =>
        inspectPause(remote, target, clean, { runId, path }),
    };
  } catch {
    return reject(
      t(
        "Could not verify the saved version. Check the Home Assistant connection and reopen the item.",
      ),
      "open",
    );
  }
}
