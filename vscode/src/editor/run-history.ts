import { window, type ExtensionContext, type TextDocument } from "vscode";
import type { Remote } from "../connection/session.ts";
import { render, type Draft } from "./draft.ts";
import {
  recordedRun,
  runs,
  runTimestamp,
  type Run,
  type RecordedVisit,
} from "./trace-data.ts";
import type { ReopenDraft } from "./trace-navigation.ts";
import { traceRanges } from "./trace-paths.ts";
import {
  registerTraceViewer,
  type RunSource,
  type Recording,
} from "./trace-viewer.ts";

function description(run: Run) {
  const time = runTimestamp(run);
  return run.finish === undefined
    ? time
    : time + " · " + (run.finish - run.start).toLocaleString() + " ms";
}

export function registerHistory(
  context: ExtensionContext,
  current: () => Remote | undefined,
  reopen: ReopenDraft,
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
    const result = await remote.client.request("trace/list", fields);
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
    const picked = await window.showQuickPick(
      history.map((run) => ({
        label: (run.failed ? "$(error) " : "$(history) ") + run.outcome,
        description: description(run),
        detail: run.trigger,
        run,
      })),
      {
        title:
          (exclude ? "Compare recorded runs · " : "Recorded runs · ") +
          target.id,
        placeHolder: exclude
          ? "Compare with " + description(exclude) + " · " + exclude.outcome
          : "Choose a run to inspect its recorded YAML",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked || stale()) return;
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
    const ranges = traceRanges(
      text,
      domain,
      steps.map((step) => step.path),
    );
    return {
      source: target.source,
      domain,
      key,
      id: target.id,
      home: target.home,
      text,
      steps,
      ranges,
      run,
    };
  }

  const show = registerTraceViewer(context, reopen, choose);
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

  async function open(
    remote: Remote,
    target: RunSource,
    run: Run,
    visit?: RecordedVisit,
  ) {
    const recording = await load(
      remote,
      target,
      run,
      () => current() !== remote,
    );
    if (recording) await show(recording, visit);
  }
  return { history, open };
}
