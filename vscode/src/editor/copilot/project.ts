import { type Conventions, conventions } from "../configuration/conventions.ts";
import type { Project } from "../configuration/project.ts";

// What a file that is included this way adds to the file that includes it.
const placements: Partial<Record<string, string>> = {
  "!include_dir_named": "The filename supplies the mapping key.",
  "!include_dir_list": "This file supplies one list item.",
  "!include_dir_merge_list": "This file contributes a list.",
  "!include_dir_merge_named":
    "This file contributes a mapping. Check for duplicate keys across files.",
};

function combine(total: Conventions, file: Conventions) {
  total.automations += file.automations;
  total.scripts += file.scripts;
  total.inlinePackages += file.inlinePackages;
  total.blueprintInstances += file.blueprintInstances;
  total.scriptFields += file.scriptFields;
  for (const key of [
    "automationIds",
    "aliases",
    "automationKeys",
    "modes",
  ] as const) {
    const group: Record<string, number> = total[key];
    for (const [name, n] of Object.entries(file[key])) group[name] += n;
  }
}

// Avoid reporting a custom integration name, package key or directory name.
function role(data: Project, path: string) {
  const domain = data.domain(path);
  const area = data.area(path);
  if (domain) return domain;
  switch (area) {
    case "root":
    case "package":
    case "packages":
    case "homeassistant":
    case "scene":
    case "dashboard":
    case "sentences":
      return area;
    default:
      return "other";
  }
}

function scriptReuse(data: Project, path: string) {
  let reused = 0,
    notifications = 0;
  const examples: {
    callers: number;
    notification: boolean;
    definitionLine?: number;
    callLine?: number;
  }[] = [];
  for (const [script, callers] of data.calls().incoming) {
    const facts = data.conventionFacts(script.path);
    if (!facts) continue;
    let count = 0;
    let callLine: number | undefined;
    for (const [caller, sites] of callers) {
      if (caller === script || !data.conventionFacts(caller.path)) continue;
      count++;
      if (caller.path === path) callLine ??= sites[0]?.from.line;
    }
    if (count < 2) continue;
    reused++;
    const notification = facts.notificationScripts.has(script.start);
    if (notification) notifications++;
    if (examples.length < 5 && (script.path === path || callLine !== undefined))
      examples.push({
        callers: count,
        notification,
        ...(script.path === path && { definitionLine: script.line + 1 }),
        callLine,
      });
  }
  return {
    scriptsWithMultipleCallers: reused,
    withDirectNotifyAction: notifications,
    activeFileExamples: examples,
  };
}

export function projectSummary({
  data,
  path,
}: {
  data: Project;
  path: string;
}) {
  const patterns = conventions();
  const files: Record<string, number> = {};
  const directives: Record<string, number> = {};
  let includes = 0,
    packages = 0,
    unclassified = 0,
    unresolved = 0;
  for (const [file, links] of data.links) {
    const kind = role(data, file);
    files[kind] = (files[kind] ?? 0) + 1;
    const facts = data.conventionFacts(file);
    if (facts) combine(patterns, facts.patterns);
    else unclassified++;
    for (const link of links) {
      includes++;
      if (link.area === "packages" || link.area === "package") packages++;
      if (link.problem || !link.targets.length) unresolved++;
      // readTags accepts only Home Assistant's five include directives.
      directives[link.tag] = (directives[link.tag] ?? 0) + 1;
    }
  }
  const parents = data.parents(path);
  const tags = [...new Set(parents.map(({ link }) => link.tag))];
  const active = data.conventionFacts(path);
  const shared = parents.length > 1;
  const placement = shared
    ? "Multiple include sites. Verify every owner before changing the file."
    : placements[tags[0]];
  return {
    scope:
      "Observed indexed YAML only. Counts describe observed patterns. Only statically resolved calls are counted. Verify candidates before reuse.",
    indexedFiles: data.links.size,
    files,
    includes,
    directives,
    packageIncludes: packages,
    unresolvedIncludes: unresolved,
    activeFileParents: parents.length,
    activeFileIncludes: data.links.get(path)?.length ?? 0,
    activeFile: {
      role: role(data, path),
      shape: active?.shape ?? "unknown",
      scriptLayout: active?.scriptLayout,
      via: tags,
      placement,
      conventions: active?.patterns,
    },
    conventions: patterns,
    scriptReuse: scriptReuse(data, path),
    includeFindings: data.findings.length,
    localProblems: data.includeProblems.local.length,
    unclassified,
    limited:
      data.limited ||
      data.includeProblems.partial ||
      unclassified > 0 ||
      unresolved > 0,
  };
}
