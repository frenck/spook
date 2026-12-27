import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { render } from "../drafts/draft.ts";
import { recordedInputs } from "./recorded-inputs.ts";
import type { Recording, RunSource } from "./recording.ts";
import { runEnding, runStory, settledRun, stepError } from "./run-story.ts";
import { anotherVersion } from "./run-version.ts";
import {
  type ChangeRow,
  moreVariables,
  summarizeChanges,
} from "./step-changes.ts";
import { stepLabels } from "./step-labels.ts";
import { recordedRun, type Run, runs, type Step } from "./trace-data.ts";
import { traceRanges } from "./trace-paths.ts";

export type RunRef = { kind: "automation" | "script"; id: string };

export type RecordingHost = {
  nameOf: (id: string) => string | undefined;
  // What is saved now. A home that does not say has no answer.
  saved: (
    home: string,
    ref: RunRef,
  ) => Promise<{ key: string; config: Record<string, unknown> } | undefined>;
};

// Reads one run. Nothing when it went stale while Home Assistant answered.
export async function loadRecording(
  remote: Remote,
  target: RunSource,
  run: Run,
  host: RecordingHost,
  stale: () => boolean,
): Promise<Recording | undefined> {
  const { source, domain, key, id, home } = target;
  const [value, ending, saved] = await Promise.all([
    remote.client
      .request("trace/get", { domain, item_id: key, run_id: run.id })
      .catch(() => {
        if (!stale())
          throw new Error(
            t(
              "Could not load this run. Home Assistant may have removed it from history.",
            ),
          );
      }),
    runEnding(remote, { domain, key, runId: run.id }),
    // Only to tell whether the run is from before the last save.
    host.saved(home, { kind: domain, id }).catch(() => undefined),
  ]);
  if (stale()) return;

  // Bound the hover cache across the entire run. Never retain the raw trace.
  const changes = new Map<Step, ChangeRow[]>();
  const budget = { remaining: 500 };
  const trace = recordedRun(
    value,
    domain,
    key,
    run.id,
    (step, variables, config) => {
      if (budget.remaining <= 0) return;
      const all = summarizeChanges(variables, config, step.path, budget);
      const rows = all.slice(0, 8);
      if (all.length > rows.length) rows.push(moreVariables(rows.length));
      if (rows.length) changes.set(step, rows);
      budget.remaining -= rows.length;
    },
  );
  if (!trace)
    throw new Error(t("This run has no usable recorded configuration."));

  const { config, steps } = trace;
  const text = render(config);
  const paths = steps.map((step) => step.path);
  const labels = stepLabels(config, paths);
  const errors = new Map<Step, string>();
  for (const step of steps) {
    const error = step.failed && stepError(ending, step);
    if (error) errors.set(step, error);
  }

  return {
    source,
    domain,
    key,
    id,
    home,
    clock: { timeZone: remote.timeZone },
    text,
    changes,
    errors,
    inputs: recordedInputs(value, domain, config, steps[0]),
    steps,
    ranges: traceRanges(text, domain, paths),
    labels,
    run: settledRun(runs([value], domain, key)[0] ?? run, ending),
    story: runStory(value, trace, { labels, ending, nameOf: host.nameOf }),
    older: saved?.key === key && anotherVersion(value, saved.config),
  };
}
