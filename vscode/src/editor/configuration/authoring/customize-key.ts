import { isMap, isScalar, parseDocument } from "yaml";

import { configurationSections } from "./domains.ts";

type Position = {
  domain: "customize" | "customize_domain";
  start: number;
  end: number;
  existing: Set<string>;
  colon: boolean;
};

export function customizeKey(
  text: string,
  offset: number,
  area: string | undefined,
): Position | undefined {
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const newline = text.indexOf("\n", offset);
  const content = text.slice(line, newline < 0 ? text.length : newline);
  const indent = Math.min(
    content.length - content.trimStart().length,
    offset - line,
  );
  const match = /^(["']?)([\w.]*)\1(?: *(:)(?=\s|$)|(?: +#.*| *)\r?$)/.exec(
    content.slice(indent),
  );
  if (!match) return;
  const [, quote, word, separator] = match;
  const start = line + indent + quote.length;
  const end = start + word.length;
  const colon = !!separator;
  if (offset < start || offset > end || (quote && !colon)) return;

  // Make even an empty first line a mapping key, then verify its exact owner.
  const probe = "__spook_customize__";
  const doc = parseDocument(
    text.slice(0, start) + probe + (colon ? "" : ": ") + text.slice(end),
    { stringKeys: true, logLevel: "error", prettyErrors: false },
  );
  if (doc.errors.length) return;
  let result: Position | undefined;
  function collect(domain: string, node: unknown) {
    if (domain !== "customize" && domain !== "customize_domain") return;
    if (!isMap(node) || node.tag || node.anchor || node.flow) return;
    const existing = new Set<string>();
    let found = false;
    for (const { key } of node.items) {
      if (
        !isScalar(key) ||
        key.tag ||
        key.anchor ||
        typeof key.value !== "string" ||
        key.value === "<<"
      )
        return;
      if (key.value === probe && key.range?.[0] === start - quote.length)
        found = true;
      else existing.add(key.value.toLowerCase());
    }
    if (found) result = { domain, start, end, existing, colon };
  }
  if (area === "customize" || area === "customize_domain")
    collect(area, doc.contents);
  else configurationSections(doc.contents, collect, area);
  return result;
}
