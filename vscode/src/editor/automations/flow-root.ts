import {
  type Document,
  isMap,
  type ParsedNode,
  parseDocument,
  type YAMLMap,
} from "yaml";

import type { DocumentKind } from "../drafts/draft.ts";

// The mapping of an automation or script whose steps are in this document. Not
// for broken YAML, for one that uses a blueprint, or for the other kind.
//
// Everything else a check or an edit cannot work with, it says itself. A tag
// that Spook does not know is a warning, for example: a check cannot tell what
// is behind it, but lines can still move with it.
export function flowRoot(
  doc: Document | Document.Parsed<ParsedNode>,
  kind?: DocumentKind,
): YAMLMap | undefined {
  const root = doc.contents;
  if (doc.errors.length || !isMap(root) || root.has("use_blueprint")) return;
  if (kind && root.has("sequence") !== (kind === "script")) return;
  return root;
}

export function flowIn(text: string, kind: DocumentKind | undefined) {
  if (kind !== "automation" && kind !== "script") return;

  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  return flowRoot(doc, kind);
}

// "action" and "actions" are the same section. With both, it is not clear
// which one is meant.
export function writtenTwice(
  root: YAMLMap,
  ...sections: ("trigger" | "condition" | "action")[]
) {
  return sections.some((name) => root.has(name) && root.has(name + "s"));
}
