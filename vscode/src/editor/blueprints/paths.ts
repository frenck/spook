import { isScalar, parseDocument } from "yaml";

export type PathPosition = {
  kind: "path";
  start: number;
  end: number;
  quote: string;
  directory: string;
};

export function lineAround(text: string, offset: number) {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  const newline = text.indexOf("\n", offset);
  const suffix = text
    .slice(offset, newline < 0 ? undefined : newline)
    .replace(/\r$/, "");
  return { start, prefix: text.slice(start, offset), suffix };
}

// The caller checks that the probe lands in a real use_blueprint mapping.
// Keep the replacement on one line and leave trailing comments intact.
export function pathPosition({
  start,
  prefix,
  suffix,
}: ReturnType<typeof lineAround>): PathPosition | undefined {
  const match = /^( *(?:- +)?path: +)(["']?)(.*)$/.exec(prefix);
  if (!match) return;
  const [, header, quote, partial] = match;
  const closed = !!quote && suffix.startsWith(quote);
  const tail = closed ? suffix.slice(1) : suffix;
  if (!/^(?: *| +#.*)$/.test(tail)) return;
  let value = partial;
  if (quote) {
    if (partial.endsWith("\\")) return;
    // Decode doubled apostrophes and JSON escapes just as the final YAML will.
    const probe = quote + partial + quote;
    const doc = parseDocument(probe, { prettyErrors: false });
    if (
      doc.errors.length ||
      !isScalar(doc.contents) ||
      doc.contents.range?.[1] !== probe.length ||
      typeof doc.contents.value !== "string"
    )
      return;
    value = doc.contents.value;
  } else if (!/^[\p{L}\p{M}\p{N}_./ -]*$/u.test(value)) return;
  if (
    /[\\:{}\p{Cc}\p{Cf}]/u.test(value) ||
    value.startsWith("/") ||
    value.includes("//") ||
    value.split("/").some((part) => part.startsWith("."))
  )
    return;
  return {
    kind: "path",
    start: start + header.length,
    end: start + prefix.length + Number(closed),
    quote,
    directory: value.slice(0, value.lastIndexOf("/") + 1),
  };
}
