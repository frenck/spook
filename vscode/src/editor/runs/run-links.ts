import { window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { requireSpook } from "../too-old.ts";
import type { Recording } from "./recording.ts";
import { calls, childSummary, linkedRuns } from "./run-matches.ts";
import { runTimestamp, type Step } from "./trace-data.ts";

type LinkSearch = {
  remote: Remote;
  source: Recording;
  // The recording was closed, or its home is no longer the connected one.
  stale: () => boolean;
};

// The run that this step called. There is one, so nothing to choose from.
export async function calledRun(
  { remote, source, stale }: LinkSearch,
  step: Step | undefined,
) {
  requireSpook(remote, "linked.runs", "linkedRuns");
  if (stale() || !step?.child || !source.steps.includes(step)) return;

  const { domain, key, runId } = step.child;
  const result = await remote.client.request("spook/editor/linked_runs", {
    domain,
    item_id: key,
    run_id: runId,
    summary_only: true,
  });
  if (stale()) return;

  const link = childSummary(result, step);
  if (link) return link;
  void window.showInformationMessage(
    t(
      "Home Assistant no longer has the run this step called. Its trace may have expired.",
    ),
  );
}

// The runs this one called, and the one that called it.
export async function chooseLinkedRun(
  { remote, source, stale }: LinkSearch,
  selected: Step | undefined,
) {
  requireSpook(remote, "linked.runs", "linkedRuns");
  if (stale()) return;
  const result = await remote.client.request("spook/editor/linked_runs", {
    domain: source.domain,
    item_id: source.key,
    run_id: source.run.id,
  });
  if (stale()) return;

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
        runTimestamp(remote, link.run),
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
  if (!stale()) return pick?.link;
}
