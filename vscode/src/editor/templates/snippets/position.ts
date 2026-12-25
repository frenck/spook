import { isMap, parseDocument, visit } from "yaml";

import { variablesIn } from "../../variables/variable-scope.ts";
import { readsToTheEnd } from "../tags.ts";

export function snippetPosition(
  text: string,
  offset: number,
  kind: "automation" | "script",
) {
  if (offset < 0 || offset > text.length) return false;
  // A trailing blank line may be outside the YAML node. Probe its actual
  // indentation with one character so a dedented sibling cannot match.
  const doc = parseDocument(text.slice(0, offset) + "x" + text.slice(offset), {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    !isMap(root) ||
    !variablesIn(root, offset, kind).length
  )
    return false;
  let found = false;
  visit(root, {
    Scalar(key, node) {
      if (
        key === "key" ||
        node.tag ||
        !node.range ||
        (node.type !== "BLOCK_LITERAL" && node.type !== "BLOCK_FOLDED")
      )
        return;
      const [start, end] = node.range;
      if (offset <= start || offset >= end) return;
      const header = text.indexOf("\n", start);
      // The body of a statement can have snippets. An unfinished tag, a
      // comment or a raw block cannot.
      found =
        header >= 0 &&
        header < offset &&
        readsToTheEnd(text.slice(header + 1, offset));
      return visit.BREAK;
    },
  });
  return found;
}
