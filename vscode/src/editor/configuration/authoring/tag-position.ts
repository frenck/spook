import { isPair, parseDocument, visit } from "yaml";

type TagPosition = { start: number; end: number; hasValue: boolean };

export function tagPosition(
  text: string,
  offset: number,
): TagPosition | undefined {
  if (!Number.isInteger(offset) || offset < 1 || offset > text.length) return;
  const prefix = /![a-z_]*$/.exec(text.slice(Math.max(0, offset - 32), offset));
  if (!prefix) return;
  const start = offset - prefix[0].length;
  const suffix = /^[a-z_]*(?=$|[\s,}\]])/.exec(text.slice(offset));
  if (!suffix) return;
  const end = offset + suffix[0].length;

  // A bare ! is YAML's non-specific tag. Give it a name so the parser
  // distinguishes it from plain text even before an argument is typed.
  const probe = "!spook_probe";
  const source = text.slice(0, start) + probe + text.slice(end);
  const doc = parseDocument(source, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "silent",
    prettyErrors: false,
  });
  if (doc.errors.length) return;
  let result: TagPosition | undefined;
  visit(doc, {
    Scalar(key, node, parents) {
      if (node.tag !== probe || !node.range || key === "key") return;
      if (parents.some((p, i) => isPair(p) && p.key === parents[i + 1])) return;
      const [from, to] = node.range;
      const after = start + probe.length;
      if (from < after || source.slice(after, from).trim()) return;
      result = { start, end, hasValue: from !== to };
      return visit.BREAK;
    },
  });
  return result;
}
