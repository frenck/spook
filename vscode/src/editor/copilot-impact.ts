import type { ConfigurationSource } from "./configuration/workspace.ts";
import type { Flow } from "./navigation/script-calls.ts";
import { projectSummary } from "./copilot-project.ts";

type Source = Pick<ConfigurationSource, "data" | "path">;

// A shared callee can be reached along multiple branches. Count each flow
// once, retain its shortest distance, and bound work even on cyclic graphs.
export function impact({ data, path }: Source, offset: number) {
  const graph = data.calls();
  const root = graph.at(path, offset);
  if (!root)
    return {
      status: "unavailable",
      reason:
        "Place the cursor on a resolved script call or inside an indexed automation or script.",
    };
  function walk(edges: typeof graph.incoming, target: Flow) {
    const queue = [{ flow: target, depth: 0 }];
    const visited = new Set<Flow>([target]);
    let cycle = false,
      limited = false,
      budget = 2000;
    const examples: { line: number; distance: number; kind: Flow["kind"] }[] =
      [];
    outer: for (const { flow, depth } of queue) {
      for (const next of edges.get(flow)?.keys() ?? []) {
        if (--budget < 0) {
          limited = true;
          break outer;
        }
        if (next === root) cycle = true;
        if (visited.has(next)) continue;
        visited.add(next);
        queue.push({ flow: next, depth: depth + 1 });
        if (next.path === path && examples.length < 10)
          examples.push({
            kind: next.kind,
            line: next.line + 1,
            distance: depth + 1,
          });
      }
    }
    const related = queue.slice(1);
    return {
      direct: related.filter((x) => x.depth === 1).length,
      indirect: related.filter((x) => x.depth > 1).length,
      automations: related.filter((x) => x.flow.kind === "automation").length,
      scripts: related.filter((x) => x.flow.kind === "script").length,
      notificationScripts: related.filter(
        ({ flow }) =>
          flow.kind === "script" &&
          data.conventionFacts(flow.path)?.notificationScripts.has(flow.start),
      ).length,
      otherFiles: new Set(
        related.map((x) => x.flow.path).filter((p) => p !== path),
      ).size,
      returnsToTarget: cycle,
      activeFileExamples: examples,
      limited,
    };
  }
  const callers = walk(graph.incoming, root),
    dependencies = walk(graph.outgoing, root);
  return {
    scope:
      "Resolved YAML script calls only. A call under the cursor targets the called script. Counts exclude the target. Dynamic, ambiguous, external and UI uses can be missed. Never infer safe deletion from zero counts.",
    target: root.kind,
    definitionLine: root.path === path ? root.line + 1 : undefined,
    callers,
    dependencies,
    limited: data.limited || callers.limited || dependencies.limited,
  };
}

export function projectHealth(source: Source) {
  const { data, path } = source;
  const summary = projectSummary(source);
  const evidence: { code: string; line: number }[] = [];
  function record(code: string, start: number) {
    if (evidence.length >= 20) return;
    const line = data.linePos(path, start)?.line;
    if (line) evidence.push({ code, line });
  }
  for (const issue of data.includeProblems.local)
    if (issue.path === path) record("yaml.or.include", issue.start);
  for (const link of data.links.get(path) ?? [])
    if (link.problem) record("include.unresolved", link.start);
  for (const issue of data.findings) {
    if (issue.source === path) record(issue.code, issue.link.start);
    for (const loc of issue.locations)
      if (loc.path === path) record(issue.code, loc.start);
  }
  const graph = data.calls();
  const collisions = data.findings.filter(
    (f) => f.code === "include.collision",
  ).length;
  return {
    scope:
      "Indexed YAML only. Prioritize load problems, then review shared effects. Empty includes, recursion and missing IDs require context. No live repairs, registry, templates or runtime checks. Active-file examples limited to 20.",
    indexedFiles: summary.indexedFiles,
    limited: summary.limited,
    loadChecks: {
      localProblems: summary.localProblems,
      unresolvedOrEmptyIncludes: summary.unresolvedIncludes,
      mergeCollisions: collisions,
      shapeMismatches: summary.includeFindings - collisions,
    },
    review: {
      automationsWithoutId: summary.conventions.automationIds.absent,
      directSelfCalls: [...graph.outgoing].filter(([caller, targets]) =>
        targets.has(caller),
      ).length,
      ...summary.scriptReuse,
    },
    activeFileEvidence: evidence,
  };
}
