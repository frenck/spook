import { window, type ExtensionContext, type TextDocument } from "vscode";
import type { Remote } from "../connection/session.ts";
import type { Draft } from "./draft.ts";
import { recordedRun, runs, type Run } from "./trace-data.ts";
import { registerTraceViewer } from "./trace-viewer.ts";

function description(run: Run) {
  const time = new Date(run.start).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  });
  return run.finish === undefined
    ? time
    : time + " · " + (run.finish - run.start).toLocaleString() + " ms";
}

export function registerHistory(
  context: ExtensionContext,
  current: () => Remote | undefined,
) {
  const show = registerTraceViewer(context);
  return async function history(doc: TextDocument, draft: Draft) {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error("Connect to the home that owns this draft first.");
    const domain = draft.kind;
    if (domain === "dashboard") return;
    const key = draft.key;
    const fields = { domain, item_id: key };
    const stale = () => doc.isClosed || current() !== remote;
    const result = await remote.client.request("trace/list", fields);
    if (stale()) return;
    const history = runs(result, domain, key);
    if (!history.length) {
      void window.showInformationMessage(
        "Home Assistant has no recorded runs for this " + domain + ".",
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
        title: "Recorded runs · " + draft.ref.id,
        placeHolder: "Choose a run to inspect its recorded YAML",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked || stale()) return;
    const { run } = picked;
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
    await show(doc.uri, domain, run, trace);
  };
}
