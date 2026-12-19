import { mapping } from "../../protocol/values.ts";
import {
  runs,
  timestamp,
  type Run,
  type Step,
  type RecordedVisit,
} from "./trace-data.ts";

export type RunMatch = {
  domain: "automation" | "script";
  id: string;
  key: string;
  run: Run;
};

type EntityMatch = RunMatch & {
  evidence: "target" | "context" | "configured";
  visit?: RecordedVisit;
};
export type LinkedRun = RunMatch & {
  relation: "caller" | "child";
  call: RecordedVisit;
};

function search<T extends RunMatch>(
  value: unknown,
  read: (
    match: RunMatch,
    entry: Record<string, unknown>,
    visit?: RecordedVisit,
  ) => T | undefined,
) {
  if (
    !mapping(value) ||
    typeof value.limited !== "boolean" ||
    !Array.isArray(value.runs)
  )
    throw new Error("Spook returned an invalid run search result.");

  const matches: T[] = [];
  for (const entry of value.runs) {
    if (!mapping(entry)) continue;
    const { domain, entity_id: id, item_id: key, path } = entry;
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
    const time = timestamp(entry.step_time);
    const visit =
      time !== undefined &&
      typeof path === "string" &&
      /^[a-z0-9_]+(?:\/[a-z0-9_]+)+$/.test(path)
        ? { path, time }
        : undefined;
    const match = read({ domain, id, key, run }, entry, visit);
    if (match) matches.push(match);
  }
  return {
    limited: value.limited || matches.length !== value.runs.length,
    matches: matches.sort((a, b) => b.run.start - a.run.start),
  };
}

export function entityRuns(value: unknown) {
  return search<EntityMatch>(value, (match, { evidence }, visit) => {
    if (
      evidence !== "target" &&
      evidence !== "configured" &&
      evidence !== "context"
    )
      return;
    return {
      ...match,
      evidence,
      ...(evidence === "target" && visit && { visit }),
    };
  });
}

export function linkedRuns(value: unknown) {
  return search<LinkedRun>(value, (match, { relation }, call) => {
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

// The run one recorded visit called, when the search found exactly that one.
export function stepCall(links: LinkedRun[], step: Step) {
  const found = links.filter(
    (link) =>
      link.relation === "child" &&
      link.call.path === step.path &&
      link.call.time === step.time &&
      calls([step], link, link),
  );
  return found.length === 1 ? found[0] : undefined;
}
