import { t } from "../../../i18n.ts";
import type { Link, ParsedFile } from "../project.ts";

type Problem = {
  path: string;
  start: number;
  end: number;
  label: string;
  message: string;
};

// Keep one example per affected file at each include. Bound propagation
// through shared directories and cycles independently of the scan budget.
export function includeProblems(
  files: ReadonlyMap<string, ParsedFile>,
  parents: (path: string) => { path: string; link: Link }[],
) {
  const local: Problem[] = [];
  let partial = false;
  const nested = new Map<Link, Problem[]>();
  const visited = new Map<string, Set<string>>();
  function add(path: string, issue: Problem) {
    const group = visited.get(path) ?? new Set<string>();
    if (group.has(issue.path) || group.size >= 12) return;
    group.add(issue.path);
    visited.set(path, group);
    queue.push({ path, issue });
  }
  const queue: { path: string; issue: Problem }[] = [];
  function record(issue: Problem) {
    if (local.length < 1000) local.push(issue);
    else partial = true;
    add(issue.path, issue);
  }
  for (const [path, file] of files) {
    if (file.shape.syntax?.length === 10) partial = true;
    for (const error of file.shape.syntax ?? [])
      record({ ...error, path, label: t("YAML syntax") });
    for (const span of file.missingPaths ?? [])
      record({
        ...span,
        path,
        label: t("Missing include path"),
        message: t("Enter a path after this include tag."),
      });
    for (const span of file.missingSecretKeys ?? [])
      record({
        ...span,
        path,
        label: t("Missing secret key"),
        message: t("Enter a key after !secret."),
      });
  }
  for (const { path, issue } of queue) {
    for (const parent of parents(path)) {
      if (parent.path === issue.path || parent.link.problem) continue;
      const examples = nested.get(parent.link) ?? [];
      if (
        examples.length >= 12 ||
        examples.some((item) => item.path === issue.path)
      )
        continue;
      examples.push(issue);
      nested.set(parent.link, examples);
      add(parent.path, issue);
    }
  }
  return { local, nested, partial };
}
