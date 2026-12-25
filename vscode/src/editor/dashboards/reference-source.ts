import {
  isAlias,
  isCollection,
  isMap,
  isScalar,
  parseDocument,
  visit,
  type Document,
  type YAMLMap,
} from "yaml";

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

// Whether everything stands where it counts. An alias, a tag, an anchor or a
// merge with << brings something in from another place, or takes it there.
// Renaming a view and moving a card take a merge that is written out right
// there, so they pass `orMerged`.
export function isWrittenOut(doc: Document, { orMerged = false } = {}) {
  let isWritten = true;
  visit(doc, (_, node) => {
    if (
      isAlias(node) ||
      ((isCollection(node) || isScalar(node)) && (node.tag || node.anchor)) ||
      (!orMerged && isMap(node) && node.has("<<"))
    ) {
      isWritten = false;
      return visit.BREAK;
    }
  });
  return isWritten;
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
