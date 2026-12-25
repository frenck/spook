import { isAlias, isMap, isScalar, visit, type YAMLMap } from "yaml";

import { possibleCredential } from "./credentials.ts";
import {
  type ConfigurationDocument,
  configurationYaml,
  type Section,
  sectionMapping,
} from "./sections.ts";

// Only send actual flow mappings from this document revision. A synthetic
// template flow or a sibling include must never be treated as a draft.
export function checkSections(doc: ConfigurationDocument, sections: Section[]) {
  const yaml = configurationYaml(doc);
  if (yaml.errors.length || yaml.directives?.yaml.version === "1.1") return [];
  const roots = new Map<YAMLMap, Section>();
  for (const section of sections) {
    const map = sectionMapping(section);
    if (map && !map.has("blueprint") && !map.has("use_blueprint"))
      roots.set(map, section);
  }
  const result: Section[] = [];
  if (!roots.size) return result;
  visit(yaml, {
    Node(_, node) {
      if (
        node.tag ||
        node.anchor ||
        isAlias(node) ||
        (isMap(node) && node.has("<<"))
      )
        return visit.SKIP;
      if (!isMap(node)) return;
      const section = roots.get(node);
      if (!section) return;
      let safe = true;
      visit(node, {
        Node(_, child) {
          if (
            isAlias(child) ||
            child.tag ||
            child.anchor ||
            (isMap(child) && child.has("<<"))
          ) {
            safe = false;
            return visit.BREAK;
          }
        },
      });
      if (safe && !possibleCredential(section.text)) result.push(section);
      return visit.SKIP;
    },
    Pair(_, pair) {
      if (!isScalar(pair.key) || pair.key.tag || pair.key.anchor)
        return visit.SKIP;
    },
  });
  return result;
}
