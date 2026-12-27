import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";

import {
  type ConfigurationDocument,
  configurationYaml,
  documentSections,
  sectionMapping,
} from "../configuration/sections.ts";

export function mode(row: YAMLMap) {
  if (!row.has("mode")) return "single";
  const value = row.get("mode");
  return value === "single" ||
    value === "restart" ||
    value === "queued" ||
    value === "parallel"
    ? value
    : "unknown";
}

export function field(row: YAMLMap, key: string) {
  return row.get(key + "s", true) ?? row.get(key, true);
}

export type Source = string | ConfigurationDocument;

export type AutomationRow = { start: number; end: number; row: YAMLMap };

// Undefined when the YAML cannot be read, which is not the same as no
// automations: a line that is still being typed takes nothing away.
export function readAutomations(
  source: Source,
  domain?: string,
): AutomationRow[] | undefined {
  const doc =
    typeof source === "string" ? { getText: () => source, version: 0 } : source;
  const text = doc.getText();
  if (domain && !["automation", "homeassistant", "packages"].includes(domain))
    return [];
  if (text.length > 1_000_000) return;
  if (!text.trim()) return [];
  // The parser may exhaust its stack before emitting diagnostics on hostile
  // flow collections. Keep failed analysis separate from other editor checks.
  try {
    const tree = configurationYaml(doc);
    if (tree.errors.length) return;
    const root = tree.contents;
    const direct =
      isSeq(root) ||
      (isMap(root) && field(root, "trigger") && field(root, "action"));
    return documentSections(doc, domain ?? (direct ? "automation" : undefined))
      .filter(({ kind }) => kind === "automation")
      .flatMap((section) => {
        const row = sectionMapping(section);
        return row ? [{ start: section.start, end: section.end, row }] : [];
      });
  } catch {
    return;
  }
}

export function automations(source: Source, domain?: string) {
  return readAutomations(source, domain) ?? [];
}

export function explicit(row: YAMLMap) {
  for (const key of ["trigger", "action", "condition"]) {
    if (row.has(key) && row.has(key + "s")) return false;
    const value = field(row, key);
    if (!value && key === "condition") continue;
    if (
      !isMap(value) &&
      !isSeq(value) &&
      !(key === "condition" && isScalar(value))
    )
      return false;
  }
  let ok = !row.has("use_blueprint");
  // Never resolve YAML aliases or expand includes, even inside action data.
  visit(row, {
    Value(_, node, path) {
      if (node.tag || node.anchor || path.length > 64) {
        ok = false;
        return visit.BREAK;
      }
    },
    Alias() {
      ok = false;
      return visit.BREAK;
    },
  });
  return ok;
}
