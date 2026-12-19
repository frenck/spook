import { window, type TextDocument } from "vscode";
import type { Remote } from "../../connection/session.ts";
import { linkedRuns, calls, stepCall } from "./run-matches.ts";
import { runTimestamp, type Step } from "./trace-data.ts";
import type { Recording } from "./trace-viewer.ts";

export async function chooseLinkedRun(
  remote: Remote,
  doc: TextDocument,
  source: Recording,
  selected: Step | undefined,
  current: () => Remote | undefined,
  direct = false,
) {
  if (!remote.client.result.capabilities.includes("linked.runs"))
    throw new Error(
      "Update Spook in Home Assistant and reconnect to follow linked runs.",
    );
  const result = await remote.client.request("spook/editor/linked_runs", {
    domain: source.domain,
    item_id: source.key,
    run_id: source.run.id,
  });
  if (doc.isClosed || current() !== remote) return;
  const { matches, limited } = linkedRuns(result);
  const links = matches.filter(
    (link) => link.relation === "caller" || calls(source.steps, link, link),
  );
  const partial = limited || links.length !== matches.length;

  // Following a calling step has one answer. Skip the picker for it.
  if (direct && selected?.child) {
    const link = stepCall(links, selected);
    if (link) return link;
    void window.showInformationMessage(
      "Home Assistant no longer has the run this step called. Its trace may have expired.",
    );
    return;
  }

  if (!links.length) {
    void window.showInformationMessage(
      partial || source.steps.some((step) => step.child)
        ? "No linked runs were available in the search. Some traces may have expired or changed."
        : "Home Assistant recorded no links to other retained runs.",
    );
    return;
  }
  const items = links.map((link) => {
    const caller = link.relation === "caller";
    const here =
      !caller &&
      link.call.path === selected?.path &&
      link.call.time === selected.time;
    return {
      label: caller
        ? "$(call-incoming) Called by " + link.id
        : "$(call-outgoing) Called " + link.id,
      description: link.run.outcome,
      detail: [here && "Selected step", link.call.path, runTimestamp(link.run)]
        .filter(Boolean)
        .join(" · "),
      here,
      link,
    };
  });
  const pick = await window.showQuickPick(
    items.sort((a, b) => Number(b.here) - Number(a.here)),
    {
      title:
        "Linked runs · " + source.id + (partial ? " · Partial results" : ""),
      placeHolder: "Follow a call or return to its calling step",
      matchOnDetail: true,
      matchOnDescription: true,
    },
  );
  if (!doc.isClosed && remote === current()) return pick?.link;
}
