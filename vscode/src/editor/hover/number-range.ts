import { parseDocument, visit } from "yaml";

// Use the complete YAML scalar. Word ranges can drop the sign or match
// a numeric fragment of a timestamp, template or entity ID.
export function numberRange(
  text: string,
  offset: number,
  document?: ReturnType<typeof parseDocument>,
): { start: number; end: number } | undefined {
  if (
    offset < 0 ||
    offset > text.length ||
    !/[\d+.-]/.test(text.slice(Math.max(0, offset - 1), offset + 1))
  )
    return;
  const doc =
    document ??
    parseDocument(text, {
      stringKeys: true,
      prettyErrors: false,
      logLevel: "error",
    });
  if (doc.errors.length) return;
  let result: { start: number; end: number } | undefined;
  visit(doc, {
    Collection(_, node) {
      if (
        node.tag ||
        !node.range ||
        offset < node.range[0] ||
        offset > node.range[1] ||
        text.startsWith("[[", node.range[0])
      )
        return visit.SKIP;
    },
    Scalar(key, node) {
      if (
        key === "key" ||
        node.tag ||
        node.type !== "PLAIN" ||
        !node.range ||
        !Number.isFinite(node.value)
      )
        return;
      const [start, end] = node.range;
      if (offset < start || offset > end) return;
      if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.slice(start, end)))
        result = { start, end };
      return visit.BREAK;
    },
  });
  return result;
}
