import {
  moreVariables,
  summarizeChanges,
  type ChangeRow,
} from "./step-changes.ts";
import { locale, t } from "../../i18n.ts";
import {
  QuickPickItemKind,
  window,
  type QuickPickItem,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { render, type Draft } from "../drafts/draft.ts";
import {
  recordedRun,
  runs,
  runDuration,
  runTimestamp,
  type Run,
  type Step,
  type RecordedVisit,
} from "./trace-data.ts";
import { chooseLinkedRun } from "./run-links.ts";
import { calls, type RunMatch } from "./run-matches.ts";
import type { MatchesDraft, ReopenDraft } from "./trace-navigation.ts";
import { stepLabels } from "./step-labels.ts";
import { recordedInputs } from "./recorded-inputs.ts";
import { traceRanges } from "./trace-paths.ts";
import {
  registerTraceViewer,
  type RunSource,
  type Recording,
} from "./trace-viewer.ts";

function description(run: Run) {
  return [runTimestamp(run), runDuration(run)].filter(Boolean).join(" · ");
}

function choices(history: Run[]) {
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
  const items: (QuickPickItem & { run?: Run })[] = [];
  let previous: string | undefined;
  for (const run of history) {
    const label = day.format(run.start);
    if (label !== previous) {
      items.push({ label, kind: QuickPickItemKind.Separator });
      previous = label;
    }
    items.push({
      label: (run.failed ? "$(error) " : "$(history) ") + t(run.outcome),
      description: description(run),
      detail: run.trigger,
      run,
    });
  }
  return items;
}

export function registerHistory(
  context: ExtensionContext,
  // The connected home, or the one a recorded run belongs to.
  current: (home: string) => Remote | undefined,
  reopen: ReopenDraft,
  sourceUri: (
    home: string,
    ref: { kind: "automation" | "script"; id: string },
    key: string,
  ) => Promise<Uri>,
  matches: MatchesDraft,
) {
  async function choose(
    doc: TextDocument,
    target: RunSource,
    exclude?: Run,
    purpose = "Choose a run to inspect its recorded YAML",
  ): Promise<Recording | undefined> {
    const remote = current(target.home);
    if (!remote || remote.home !== target.home)
      throw new Error(
        t("Connect to the home that owns this {0} first.", t(target.domain)),
      );
    const { domain, key } = target;
    const fields = { domain, item_id: key };
    const stale = () => doc.isClosed || current(target.home) !== remote;
    if (stale()) return;
    const result = await remote.client
      .request("trace/list", fields)
      .catch((error) => {
        if (!stale()) throw error;
      });
    if (stale()) return;
    const history = runs(result, domain, key).filter(
      (run) => run.id !== exclude?.id,
    );
    if (!history.length) {
      void window.showInformationMessage(
        exclude
          ? t("There are no other recorded runs for this {0}.", t(domain))
          : t("Home Assistant has no recorded runs for this {0}.", t(domain)),
      );
      return;
    }
    const picked = await window.showQuickPick(choices(history), {
      title:
        (exclude ? t("Compare recorded runs") : t("Recorded runs")) +
        " · " +
        target.id,
      placeHolder: exclude
        ? t("Compare with {0}", description(exclude)) +
          " · " +
          t(exclude.outcome)
        : t(purpose),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked?.run || stale()) return;
    return load(remote, target, picked.run, stale);
  }

  async function load(
    remote: Remote,
    target: RunSource,
    run: Run,
    stale: () => boolean,
  ) {
    const { domain, key } = target;
    const fields = { domain, item_id: key };
    const value = await remote.client
      .request("trace/get", { ...fields, run_id: run.id })
      .catch(() => {
        if (!stale())
          throw new Error(
            t(
              "Could not load this run. Home Assistant may have removed it from history.",
            ),
          );
      });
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
    const text = render(trace.config);
    const steps = trace.steps;
    const paths = steps.map((step) => step.path);
    const ranges = traceRanges(text, domain, paths);
    const labels = stepLabels(trace.config, paths);
    return {
      source: target.source,
      domain,
      key,
      id: target.id,
      home: target.home,
      text,
      changes,
      inputs: recordedInputs(value, domain, trace.config, steps[0]),
      steps,
      ranges,
      labels,
      run: runs([value], domain, key)[0] ?? run,
    };
  }

  const show = registerTraceViewer(
    context,
    reopen,
    choose,
    async (doc, source, step, direct) => {
      const remote = current(source.home);
      if (!remote || remote.home !== source.home)
        throw new Error(t("Connect to the original home to follow this run."));
      const link = await chooseLinkedRun(
        remote,
        doc,
        source,
        step,
        () => current(source.home),
        direct,
      );
      if (!link || current(source.home) !== remote || doc.isClosed) return;
      const recording = await loadMatch(remote, link, () => !doc.isClosed);
      if (!recording || doc.isClosed || current(source.home) !== remote) return;
      if (link.relation === "caller" && !calls(recording.steps, link, source))
        throw new Error(t("The recorded call is no longer available."));
      await show(recording, link.relation === "caller" ? link.call : undefined);
    },
    matches,
    current,
  );
  async function history(doc: TextDocument, draft: Draft) {
    if (draft.kind === "dashboard" || draft.kind === "scene") return;
    const recording = await choose(doc, {
      source: doc.uri,
      domain: draft.kind,
      key: draft.key,
      id: draft.ref.id,
      home: draft.home,
    });
    if (recording) await show(recording);
  }

  async function loadMatch(
    remote: Remote,
    { id, domain, key, run }: RunMatch,
    valid = () => true,
  ) {
    const source = await sourceUri(remote.home, { kind: domain, id }, key);
    if (remote !== current(remote.home) || !valid()) return;
    return load(
      remote,
      { source, domain, key, id, home: remote.home },
      run,
      () => current(remote.home) !== remote || !valid(),
    );
  }

  async function open(
    remote: Remote,
    match: RunMatch,
    visit?: RecordedVisit,
    valid = () => true,
  ) {
    const recording = await loadMatch(remote, match, valid);
    if (recording && remote === current(remote.home) && valid())
      await show(recording, visit);
  }
  return { history, open, choose, snapshot: show.snapshot };
}
