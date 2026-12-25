import { isMap, isScalar, parseDocument, visit, type YAMLMap } from "yaml";

export const parseDashboard = (text: string, keepSourceTokens = false) =>
  parseDocument(text, {
    keepSourceTokens,
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });

// Share one syntax tree across the outline and all reference kinds.
export function referenceSource(text: string, doc = parseDashboard(text)) {
  const root = doc.contents;
  if (doc.errors.length || !isMap(root)) return;

  return { root, safe: safeMaps(root) };
}

export function safeMaps(root: YAMLMap) {
  // A tagged or generated container also makes its descendants opaque.
  const safe = new Set<YAMLMap>();
  visit(root, {
    Collection(_, node) {
      if (node.tag || node.anchor) return visit.SKIP;
      if (!isMap(node)) return;
      if (
        node.has("<<") ||
        node.has("strategy") ||
        node.items.some(({ key }) => !isScalar(key) || key.tag || key.anchor)
      )
        return visit.SKIP;
      for (const key of ["type", "condition", "action"]) {
        const type = node.get(key, true);
        if (
          type &&
          (!isScalar(type) ||
            type.tag ||
            type.anchor ||
            typeof type.value !== "string" ||
            !/^[a-z0-9_-]+$/.test(type.value))
        )
          return visit.SKIP;
      }
      safe.add(node);
    },
  });
  return safe;
}
