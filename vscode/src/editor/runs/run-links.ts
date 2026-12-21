import { t } from "../../i18n.ts";
import { window, type TextDocument } from "vscode";
import type { Remote } from "../../connection/session.ts";
import { childSummary, linkedRuns, calls, stepCall } from "./run-matches.ts";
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
      t("Update Spook in Home Assistant and reconnect to follow linked runs."),
    );
  if (doc.isClosed || current() !== remote || source.home !== remote.home)
    return;
  if (direct && (!selected?.child || !source.steps.includes(selected))) return;
  const child =
    direct && remote.client.result.capabilities.includes("linked.run_summary")
      ? selected?.child
      : undefined;
  const result = await remote.client.request(
    "spook/editor/linked_runs",
    child
      ? {
          domain: child.domain,
          item_id: child.key,
          run_id: child.runId,
          summary_only: true,
        }
      : {
          domain: source.domain,
          item_id: source.key,
          run_id: source.run.id,
        },
  );
  if (doc.isClosed || current() !== remote) return;
  // Following a calling step has one answer. Skip the picker for it.
  if (direct && selected?.child) {
    const link = child
      ? childSummary(result, selected)
      : stepCall(linkedRuns(result).matches, selected);
    if (link) return link;
    void window.showInformationMessage(
      t(
        "Home Assistant no longer has the run this step called. Its trace may have expired.",
      ),
    );
    return;
  }

  const { matches, limited } = linkedRuns(result);
  const links = matches.filter(
    (link) => link.relation === "caller" || calls(source.steps, link, link),
  );
  const partial = limited || links.length !== matches.length;

  if (!links.length) {
    void window.showInformationMessage(
      partial || source.steps.some((step) => step.child)
        ? t(
            "No linked runs were available in the search. Some traces may have expired or changed.",
          )
        : t("Home Assistant recorded no links to other retained runs."),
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
        ? "$(call-incoming) " + t("Called by {0}", link.id)
        : "$(call-outgoing) " + t("Called {0}", link.id),
      description: t(link.run.outcome),
      detail: [
        here && t("Selected step"),
        link.call.path,
        runTimestamp(link.run),
      ]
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
        t("Linked runs") +
        " · " +
        source.id +
        (partial ? " · " + t("Partial results") : ""),
      placeHolder: t("Follow a call or return to its calling step"),
      matchOnDetail: true,
      matchOnDescription: true,
    },
  );
  if (!doc.isClosed && remote === current()) return pick?.link;
}
