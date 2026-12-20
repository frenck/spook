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
  const day = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
  const items: (QuickPickItem & { run?: Run })[] = [];
  let previous: string | undefined;
  for (const run of history) {
    const label = day.format(run.start);
    if (label !== previous) {
      items.push({ label, kind: QuickPickItemKind.Separator });
      previous = label;
    }
    items.push({
      label: (run.failed ? "$(error) " : "$(history) ") + run.outcome,
      description: description(run),
      detail: run.trigger,
      run,
    });
  }
  return items;
}

export function registerHistory(
  context: ExtensionContext,
  current: () => Remote | undefined,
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
  ): Promise<Recording | undefined> {
    const remote = current();
    if (!remote || remote.home !== target.home)
      throw new Error(
        "Connect to the home that owns this " + target.domain + " first.",
      );
    const { domain, key } = target;
    const fields = { domain, item_id: key };
    const stale = () => doc.isClosed || current() !== remote;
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
          ? "There are no other recorded runs for this " + domain + "."
          : "Home Assistant has no recorded runs for this " + domain + ".",
      );
      return;
    }
    const picked = await window.showQuickPick(choices(history), {
      title:
        (exclude ? "Compare recorded runs · " : "Recorded runs · ") + target.id,
      placeHolder: exclude
        ? "Compare with " + description(exclude) + " · " + exclude.outcome
        : "Choose a run to inspect its recorded YAML",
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
            "Could not load this run. Home Assistant may have removed it from history.",
          );
      });
    if (stale()) return;
    const trace = recordedRun(value, domain, key, run.id);
    if (!trace)
      throw new Error("This run has no usable recorded configuration.");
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
      inputs: recordedInputs(value, domain, trace.config, steps[0]),
      steps,
      ranges,
      labels,
      run,
    };
  }

  const show = registerTraceViewer(
    context,
    reopen,
    choose,
    async (doc, source, step, direct) => {
      const remote = current();
      if (!remote || remote.home !== source.home)
        throw new Error("Connect to the original home to follow this run.");
      const link = await chooseLinkedRun(
        remote,
        doc,
        source,
        step,
        current,
        direct,
      );
      if (!link) return;
      const recording = await loadMatch(remote, link);
      if (!recording || doc.isClosed) return;
      if (link.relation === "caller" && !calls(recording.steps, link, source))
        throw new Error("The recorded call is no longer available.");
      await show(recording, link.relation === "caller" ? link.call : undefined);
    },
    matches,
    current,
  );
  async function history(doc: TextDocument, draft: Draft) {
    if (draft.kind === "dashboard") return;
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
    if (remote !== current() || !valid()) return;
    return load(
      remote,
      { source, domain, key, id, home: remote.home },
      run,
      () => current() !== remote || !valid(),
    );
  }

  async function open(
    remote: Remote,
    match: RunMatch,
    visit?: RecordedVisit,
    valid = () => true,
  ) {
    const recording = await loadMatch(remote, match, valid);
    if (recording && remote === current() && valid())
      await show(recording, visit);
  }
  return { history, open };
}
