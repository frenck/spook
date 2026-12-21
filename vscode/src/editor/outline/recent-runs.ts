import { t } from "../../i18n.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { Draft } from "../drafts/draft.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { runs, runDuration, runTimestamp } from "../runs/trace-data.ts";

export type RecentRun = {
  id: string;
  label: string;
  description: string;
  icon: string;
  match: RunMatch;
  children: [];
};

function recordingDomain(remote: Remote, draft: Draft) {
  if (
    draft.home === remote.home &&
    draft.kind !== "dashboard" &&
    draft.kind !== "scene" &&
    !draft.isNew &&
    draft.key
  )
    return draft.kind;
}

export async function recentRuns(
  remote: Remote,
  draft: Draft,
): Promise<RecentRun[]> {
  const domain = recordingDomain(remote, draft);
  if (!domain) return [];
  const { key } = draft;

  // Home Assistant indexes recordings by storage key, even after a rename.
  const raw = await remote.client
    .request("trace/list", { domain, item_id: key })
    .catch(() => undefined);
  if (!Array.isArray(raw)) throw new Error(t("Could not load recorded runs."));

  const rows: RecentRun[] = [];
  const seen = new Set<string>();
  for (const run of runs(raw, domain, key)) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    rows.push({
      id: "runs/" + run.id,
      label: t(run.outcome),
      description: [runTimestamp(run), runDuration(run), run.trigger]
        .filter(Boolean)
        .join(" · "),
      icon: run.failed
        ? "error"
        : run.outcome === "Finished"
          ? "pass"
          : run.outcome === "Running"
            ? "play-circle"
            : "history",
      match: { domain, key, id: draft.ref.id, run },
      children: [],
    });
    if (rows.length === 5) break;
  }
  return rows;
}

// Start events do not report completion. Recheck running entries for up to
// a minute, backing off so a long delay cannot keep the sidebar polling.
const rechecks = [1000, 2000, 4000, 8000, 15000, 30000];

export function watchRuns(
  remote: Remote,
  draft: Draft,
  changed: (rows: RecentRun[] | undefined) => void,
): () => void {
  const domain = recordingDomain(remote, draft);
  if (!domain) {
    changed([]);
    return () => {};
  }
  const event_type =
    domain === "automation" ? "automation_triggered" : "script_started";
  let stopped = false;
  let loading = false;
  let dirty = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(refresh, delay);
  }

  async function refresh() {
    loading = true;
    dirty = false;
    const rows = await recentRuns(remote, draft).catch(() => undefined);
    loading = false;
    if (stopped) return;
    // A start during trace/list invalidates the response. Read again once.
    if (dirty) return schedule(300);
    if (
      attempt < rechecks.length &&
      rows?.some((row) => row.match.run.outcome === "Running")
    )
      schedule(rechecks[attempt++]);
    changed(rows);
  }

  const subscription = remote.client
    .subscribe("subscribe_events", { event_type }, (event) => {
      if (
        stopped ||
        !mapping(event) ||
        !mapping(event.data) ||
        event.data.entity_id !== draft.ref.id
      )
        return;
      attempt = 0;
      if (loading) dirty = true;
      else schedule(300);
    })
    .catch(() => undefined);
  void refresh();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    void subscription.then((stop) => stop?.());
  };
}
