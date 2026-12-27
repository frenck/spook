import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import {
  type RecordedVisit,
  type Run,
  runs,
  type Step,
  timestamp,
} from "./trace-data.ts";

export type RunMatch = {
  domain: "automation" | "script";
  id: string;
  key: string;
  run: Run;
};

// What it takes to open a run that is known, but was not in a list. The run
// itself is read when it opens.
export function foundRun(run: Pick<Run, "id" | "start">): Run {
  return { ...run, outcome: "Unknown outcome", failed: false };
}

export type EntityMatch = RunMatch & {
  evidence: "target" | "context" | "configured";
  visit?: RecordedVisit;
  visits?: RecordedVisit[];
  visitsLimited?: boolean;
  sharedContext?: boolean;
};
type LinkedRun = RunMatch & {
  relation: "caller" | "child";
  call: RecordedVisit;
};

function recordedVisit({ path, step_time }: Record<string, unknown>) {
  const time = timestamp(step_time);
  if (
    time !== undefined &&
    typeof path === "string" &&
    /^[a-z0-9_]+(?:\/[a-z0-9_]+)+$/.test(path)
  )
    return { path, time };
}

function targetVisit(value: unknown) {
  const visit = mapping(value) ? recordedVisit(value) : undefined;
  if (visit && /^(action|sequence)\/\d+(?:\/|$)/.test(visit.path)) return visit;
}

function targetVisits(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 25) return;
  const visits: RecordedVisit[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const visit = targetVisit(entry);
    if (!visit) return;
    // Repeats share a path. Only the path and instant together identify a visit.
    const key = visit.path + ":" + visit.time;
    if (seen.has(key)) return;
    seen.add(key);
    visits.push(visit);
  }
  return visits;
}

function search<T extends RunMatch>(
  value: unknown,
  read: (match: RunMatch, entry: Record<string, unknown>) => T | undefined,
) {
  if (
    !mapping(value) ||
    typeof value.limited !== "boolean" ||
    !Array.isArray(value.runs)
  )
    throw new Error(t("Spook returned an invalid run search result."));

  const matches: T[] = [];
  for (const entry of value.runs) {
    if (!mapping(entry)) continue;
    const { domain, entity_id: id, item_id: key } = entry;
    if (
      (domain !== "automation" && domain !== "script") ||
      typeof id !== "string" ||
      !id.startsWith(domain + ".") ||
      !/^[a-z_]+\.[a-z0-9_]+$/.test(id) ||
      typeof key !== "string"
    )
      continue;
    const [run] = runs([entry], domain, key);
    if (!run) continue;
    const match = read({ domain, id, key, run }, entry);
    if (match) matches.push(match);
  }
  return {
    limited: value.limited || matches.length !== value.runs.length,
    matches: matches.sort((a, b) => b.run.start - a.run.start),
  };
}

export function entityRuns(value: unknown) {
  return search<EntityMatch>(value, (match, entry) => {
    const { evidence, visits_limited, shared_context } = entry;
    if (
      evidence !== "target" &&
      evidence !== "configured" &&
      evidence !== "context"
    )
      return;
    const result: EntityMatch = { ...match, evidence };
    if (evidence !== "target") return result;
    // The first visit can be good when the list as a whole is not.
    const sent: unknown[] = Array.isArray(entry.visits) ? entry.visits : [];
    const visit = targetVisit(sent[0]);
    if (visit) result.visit = visit;
    if (typeof shared_context === "boolean")
      result.sharedContext = shared_context;
    if (typeof visits_limited === "boolean")
      result.visitsLimited = visits_limited;
    const visits = targetVisits(entry.visits);
    if (visits) result.visits = visits;
    else result.visitsLimited = true;
    return result;
  });
}

export function runMatches(value: unknown) {
  return search<RunMatch>(value, (match) => match);
}

export function childSummary(value: unknown, step: Step) {
  const { matches, limited } = runMatches(value);
  if (limited || matches.length !== 1) return;
  const link: LinkedRun = {
    ...matches[0],
    relation: "child",
    call: { path: step.path, time: step.time },
  };
  if (calls([step], link, link)) return link;
}

export function linkedRuns(value: unknown) {
  return search<LinkedRun>(value, (match, entry) => {
    const { relation } = entry;
    const call = recordedVisit(entry);
    if (!call || (relation !== "caller" && relation !== "child")) return;
    return { ...match, relation, call };
  });
}

export function calls(steps: Step[], link: LinkedRun, target: RunMatch) {
  return steps.some(
    ({ path, time, child }) =>
      path === link.call.path &&
      time === link.call.time &&
      child?.domain === target.domain &&
      child.key === target.key &&
      child.runId === target.run.id,
  );
}
