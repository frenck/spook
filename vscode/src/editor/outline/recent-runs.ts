import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { listenTo } from "../../protocol/events.ts";
import { mapping } from "../../protocol/values.ts";
import type { Draft } from "../drafts/draft.ts";
import { itemRuns, runIcon } from "../runs/run-list.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { runDuration, runTimestamp } from "../runs/trace-data.ts";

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
  const { id } = draft.ref;
  const list = await itemRuns(remote, { domain, id }, key).catch(() => {
    throw new Error(t("Could not load recorded runs."));
  });
  return list.matches.slice(0, 5).map((match) => {
    const { run } = match;
    return {
      id: "runs/" + run.id,
      label: t(run.outcome),
      description: [runTimestamp(remote, run), runDuration(run), run.trigger]
        .filter(Boolean)
        .join(" · "),
      icon: runIcon(match),
      match: { domain, key, id, run },
      children: [],
    };
  });
}

// Start events do not report completion. Recheck running entries, and a list
// that did not come, for up to a minute. Backing off keeps a long delay from
// polling for the sidebar.
const rechecks = [1000, 2000, 4000, 8000, 15000, 30000];

export function watchRuns(
  remote: Remote,
  draft: Draft,
  changed: (rows: RecentRun[]) => void,
): () => void {
  const domain = recordingDomain(remote, draft);
  if (!domain) {
    changed([]);
    return () => {};
  }
  const started =
    domain === "automation" ? "automation_triggered" : "script_started";
  let stopped = false;
  let loading = false;
  let dirty = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), delay);
  }

  async function refresh() {
    loading = true;
    dirty = false;
    // Without an answer the outline keeps the runs it has.
    const rows = await recentRuns(remote, draft).catch(() => undefined);
    loading = false;
    if (stopped) return;
    // A start during trace/list invalidates the response. Read again once.
    if (dirty) return schedule(300);
    if (
      attempt < rechecks.length &&
      (!rows || rows.some((row) => row.match.run.outcome === "Running"))
    )
      schedule(rechecks[attempt++]);
    if (rows) changed(rows);
  }

  const stopListening = listenTo(remote.client, [started], (_type, event) => {
    if (
      !mapping(event) ||
      !mapping(event.data) ||
      event.data.entity_id !== draft.ref.id
    )
      return;
    attempt = 0;
    if (loading) dirty = true;
    else schedule(300);
  });
  void refresh();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    stopListening();
  };
}
