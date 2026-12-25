import type { YAMLMap } from "yaml";

import {
  cachedAnalysis,
  documentSections,
  sectionMapping,
} from "../configuration/sections.ts";
import { templateBlocks } from "../configuration/template-flows.ts";

type Root = { root: YAMLMap; kind: "automation" | "script" };

// Keep original YAML nodes so that edits refer to the full file. Only the
// block-level flow of a template integration shares automation syntax.
export const cleanupRoots = cachedAnalysis((doc, domain) => {
  const roots: Root[] = [];
  for (const section of documentSections(doc, domain)) {
    const root = sectionMapping(section);
    if (root) roots.push({ root, kind: section.kind });
  }
  for (const root of templateBlocks(doc, domain ?? "root")) {
    if (!root.has("sequence")) roots.push({ root, kind: "automation" });
  }
  return roots;
});
