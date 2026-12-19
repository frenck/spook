import { mapping } from "./action-catalog.ts";
import { runs, timestamp, type Run, type RecordedVisit } from "./trace-data.ts";

type Match = {
  domain: "automation" | "script";
  id: string;
  key: string;
  run: Run;
  evidence: "target" | "context" | "configured";
  visit?: RecordedVisit;
};

export function entityRuns(value: unknown) {
  if (
    !mapping(value) ||
    typeof value.limited !== "boolean" ||
    !Array.isArray(value.runs)
  )
    throw new Error("Spook returned an invalid run search result.");

  const matches: Match[] = [];
  for (const entry of value.runs) {
    if (!mapping(entry)) continue;
    const { domain, entity_id: id, item_id: key, evidence, path } = entry;
    if (
      (domain !== "automation" && domain !== "script") ||
      typeof id !== "string" ||
      !id.startsWith(domain + ".") ||
      !/^[a-z_]+\.[a-z0-9_]+$/.test(id) ||
      typeof key !== "string" ||
      (evidence !== "target" &&
        evidence !== "context" &&
        evidence !== "configured")
    )
      continue;
    const [run] = runs([entry], domain, key);
    if (!run) continue;
    const time = timestamp(entry.step_time);
    const match: Match = { domain, id, key, run, evidence };
    if (
      evidence === "target" &&
      time !== undefined &&
      typeof path === "string" &&
      /^[a-z0-9_]+(?:\/[a-z0-9_]+)+$/.test(path)
    )
      match.visit = { path, time };
    matches.push(match);
  }
  return {
    limited: value.limited || matches.length !== value.runs.length,
    matches: matches.sort((a, b) => b.run.start - a.run.start),
  };
}
