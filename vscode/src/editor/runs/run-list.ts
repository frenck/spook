import type { Remote } from "../../connection/session.ts";
import { countText, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { mapping } from "../../protocol/values.ts";
import { SpookTooOld } from "../too-old.ts";
import { type RunMatch, runMatches } from "./run-matches.ts";
import { runs } from "./trace-data.ts";

export type RunFilter = "all" | "errors" | "conditions";

// Why there is nothing to show. Only ever what the home is sure of.
export type WhyNone = {
  reason:
    | "off"
    | "not_loaded"
    | "no_id"
    | "keeps_none"
    | "not_since_start"
    | "unknown";
  // What Home Assistant says is wrong with it.
  problem?: string;
};

export type RunItem = { domain: "automation" | "script"; id: string };

const reasons = new Set<unknown>([
  "off",
  "not_loaded",
  "no_id",
  "keeps_none",
  "not_since_start",
]);

function whyNone({ why, load_error }: Record<string, unknown>): WhyNone {
  if (!reasons.has(why)) return { reason: "unknown" };
  return {
    reason: why as WhyNone["reason"],
    ...(typeof load_error === "string" && { problem: load_error }),
  };
}

function readList(value: unknown) {
  if (!mapping(value))
    throw new Error(t("Spook returned an invalid run search result."));
  const { matches, limited } = runMatches(value);

  // How many runs Home Assistant keeps of each.
  const keeps = new Map<string, number>();
  if (mapping(value.kept))
    for (const [id, count] of Object.entries(value.kept))
      if (typeof count === "number") keeps.set(id, count);
  return { matches, limited, keeps, why: whyNone(value) };
}

export type RunList = ReturnType<typeof readList>;

// One request, however many automations and scripts there are.
export async function homeRuns(remote: Remote, filter: RunFilter) {
  return readList(
    await remote.client.request(
      "spook/editor/recent_runs",
      filter === "all" ? {} : { only: filter },
    ),
  );
}

// The runs of one automation or script. The key is what Home Assistant stores
// them under, also after a rename. One without an ID has no key.
export async function itemRuns(
  remote: Remote,
  { domain, id }: RunItem,
  key?: string,
) {
  if (can(remote, "recent.runs")) {
    const list = readList(
      await remote.client.request(
        "spook/editor/recent_runs",
        key ? { domain, item_id: key } : { entity_id: id },
      ),
    );
    return { ...list, keeps: [...list.keeps.values()][0] };
  }

  // An older Spook. Home Assistant has the runs, but not why there are none.
  if (!key) throw new SpookTooOld(remote, "recentRuns");
  const listed = await remote.client.request("trace/list", {
    domain,
    item_id: key,
  });
  if (!Array.isArray(listed))
    throw new Error(t("Could not load recorded runs."));
  const seen = new Set<string>();
  const matches: RunMatch[] = [];
  for (const run of runs(listed, domain, key)) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    matches.push({ domain, id, key, run });
  }
  const why: WhyNone = { reason: "unknown" };
  return { matches, limited: false, keeps: undefined, why };
}

export function limitedText(shown: number) {
  return countText(
    shown,
    "The list stops here. It has the newest run.",
    "The list stops here. It has the newest {0} runs.",
  );
}

export type Fold = { kind: "fold"; item: RunItem; runs: RunMatch[] };
export type RunRow = { kind: "run"; match: RunMatch; folded: boolean };

// One automation that ran forty times is one line. Two motion lights that take
// turns never have two runs in a row, so all runs of an item go together, on
// the place of the newest. What failed or still runs is what somebody came for,
// and stays on a line of its own.
export function foldRuns(matches: RunMatch[]): (Fold | RunRow)[] {
  const rows: (Fold | RunRow)[] = [];
  const folds = new Map<string, Fold>();
  for (const match of matches) {
    const { run, domain, id } = match;
    if (run.failed || run.outcome === "Running") {
      rows.push({ kind: "run", match, folded: false });
      continue;
    }

    const fold = folds.get(id);
    if (fold) {
      fold.runs.push(match);
      continue;
    }
    const next: Fold = { kind: "fold", item: { domain, id }, runs: [match] };
    folds.set(id, next);
    rows.push(next);
  }

  // A fold with one run in it only hides that run.
  return rows.map((row) =>
    row.kind === "fold" && row.runs.length === 1
      ? { kind: "run", match: row.runs[0], folded: false }
      : row,
  );
}

const icons = new Map([
  ["Finished", "pass"],
  ["Running", "play-circle"],
  ["Conditions not met", "circle-outline"],
  ["Stopped by a condition", "circle-outline"],
  ["Not triggered", "circle-outline"],
  ["Skipped · already running", "debug-step-over"],
  ["Skipped · run limit reached", "debug-step-over"],
  ["Cancelled", "circle-slash"],
  ["Aborted", "debug-stop"],
  ["Cut off", "debug-disconnect"],
  ["Unknown outcome", "question"],
]);

export function runIcon({ run }: RunMatch) {
  return run.failed ? "error" : (icons.get(run.outcome) ?? "history");
}
