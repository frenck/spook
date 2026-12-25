import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";

import { displayName } from "../../../connection/home.ts";
import type { DocumentKind } from "../../drafts/draft.ts";

export const maxTitleSourceLength = 256_000;

export function nameField(kind: DocumentKind) {
  if (kind === "dashboard") return "title";
  return kind === "scene" ? "name" : "alias";
}

// Recovery lists can contain many unsaved documents. A missing title must
// never expose another field, a parser error, or a preview of the YAML.
export function draftTitle(
  text: string,
  kind: DocumentKind,
): string | undefined {
  if (!text || text.length > maxTitleSourceLength) return;
  try {
    const doc = parseDocument(text, {
      stringKeys: true,
      prettyErrors: false,
      logLevel: "error",
    });
    const root = doc.contents;
    if (doc.errors.length || doc.warnings.length || !isMap(root)) return;
    const value = root.get(nameField(kind), true);
    if (
      !isScalar(value) ||
      !value.range ||
      typeof value.value !== "string" ||
      value.type === "BLOCK_LITERAL" ||
      value.type === "BLOCK_FOLDED" ||
      /[\r\n\u0085\u2028\u2029]/.test(
        text.slice(value.range[0], value.range[1]),
      ) ||
      /[\r\n\u0085\u2028\u2029]|\{[{%#]|\[\[\[|^\s*!(?:secret|env_var|input|include)\b/i.test(
        value.value,
      )
    )
      return;
    let unsafe = false;
    visit(doc, {
      Node(_, node) {
        if (
          isAlias(node) ||
          node.anchor ||
          node.tag ||
          (isMap(node) && node.has("<<"))
        ) {
          unsafe = true;
          return visit.BREAK;
        }
      },
    });
    if (unsafe) return;
    const title = displayName(value.value, "");
    if (title && !title.includes("$(")) return title;
  } catch {
    // A deeply nested or incomplete draft may exceed parser limits.
    return;
  }
}
