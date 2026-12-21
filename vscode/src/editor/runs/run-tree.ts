import { countText, locale, t } from "../../i18n.ts";
import type { Remote } from "../../connection/session.ts";
import { documentCategories } from "../workspace/document-categories.ts";
import {
  explorerFolders,
  type ExplorerCategory,
  type ExplorerFile,
} from "../workspace/explorer-model.ts";
import type { RunMatch } from "./run-matches.ts";
import { runs, type Run } from "./trace-data.ts";

export type RecordingRow = { file: ExplorerFile; match: RunMatch };
export type RunNode =
  ExplorerCategory | ExplorerFile | RecordingRow | { message: string };

export async function automationRoots(remote: Remote) {
  const [folder] = await explorerFolders(
    remote,
    documentCategories(remote, "automation"),
    "automation",
  );
  if (folder.unavailable) throw new Error(t("Could not load automations."));
  return [...folder.categories, ...folder.children];
}

export const runFilters = [
  "All runs",
  "Errors",
  "Conditions not met",
  "Skipped",
  "Not triggered",
  "Cancelled",
  "Aborted",
  "Finished",
  "Running",
  "Unknown outcome",
] as const;
export type RunFilter = (typeof runFilters)[number];

export function runOutcome(run: Run) {
  if (run.failed) return "Errors";
  if (run.outcome.startsWith("Skipped · ")) return "Skipped";
  return run.outcome;
}

// Only expanded automations request history. An entity ID is not a trace key.
export async function recentRuns(
  file: ExplorerFile,
  filter: RunFilter = "All runs",
): Promise<RunNode[]> {
  const { remote, ref, traceKey: key } = file;
  if (!key)
    return [{ message: t("An automation ID is required to record runs.") }];
  const raw = await remote.client
    .request("trace/list", { domain: "automation", item_id: key })
    .catch(() => undefined);
  if (!Array.isArray(raw))
    return [{ message: t("Could not load runs. Refresh to retry.") }];
  if (!raw.length) return [{ message: t("No recorded runs") }];
  const seen = new Set<string>();
  const history = runs(raw, "automation", key).filter((run) => {
    if (seen.has(run.id)) return false;
    seen.add(run.id);
    return true;
  });
  if (!history.length) return [{ message: t("No usable run records") }];
  // A rare failure may be older than the most recent 25 successful runs.
  const matches =
    filter === "All runs"
      ? history
      : history.filter((run) => runOutcome(run) === filter);
  const rows: RunNode[] = matches.slice(0, 25).map((run) => ({
    file,
    match: { domain: "automation", id: ref.id, key, run },
  }));
  if (filter !== "All runs") {
    const total = countText(
      history.length,
      "{0} recorded run",
      "{0} recorded runs",
    );
    const count =
      matches.length > rows.length
        ? t(
            "Showing {0} of {1} matches",
            rows.length.toLocaleString(locale),
            matches.length.toLocaleString(locale),
          )
        : countText(matches.length, "{0} match", "{0} matches");
    rows.push({ message: count + " · " + total });
  }
  return rows;
}
