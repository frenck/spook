import { isMap, isScalar, isSeq } from "yaml";

import { insideQuotes } from "../yaml/text-range.ts";
import { dashboardCalls } from "./dashboard-calls.ts";
import { navigationSlots } from "./dashboard-position.ts";
import { navigationPath } from "./dashboard-routes.ts";
import { dashboardCards, opaque } from "./layout.ts";
import { referenceSource } from "./reference-source.ts";

type PartLink = {
  kind: "action" | "navigation" | "theme";
  value: string;
  start: number;
  end: number;
};

export function partLinks(
  text: string,
  source = referenceSource(text),
): PartLink[] {
  if (!source) return [];
  const { root, safe } = source;
  const views = root.get("views", true);
  if (!isSeq(views)) return [];
  const links: PartLink[] = [];

  function add(kind: PartLink["kind"], node: unknown) {
    if (
      !isScalar(node) ||
      node.tag ||
      node.anchor ||
      typeof node.value !== "string" ||
      !["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(node.type ?? "")
    )
      return;
    const range = insideQuotes(node);
    if (!range) return;
    const { start } = range;
    let { end } = range;
    const raw = text.slice(start, end);
    if (/[\r\n]/.test(raw)) return;
    let { value } = node;
    if (kind === "navigation") {
      value = value.split(/[?#]/, 1)[0].replace(/\/$/, "");
      const original = value;
      if (value.includes("%")) value = navigationPath(node.value)?.path ?? "";
      if (
        !/^\/[a-z0-9_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*$/u.test(value) ||
        !raw.startsWith(original)
      )
        return;
      end = start + original.length;
    }
    if (
      !value.trim() ||
      value.length > 255 ||
      /\p{Cc}|\{[{%#]|\[\[|:\/\/|[?#]/u.test(value)
    )
      return;
    links.push({ kind, value, start, end });
  }

  for (const view of views.items) {
    if (!isMap(view) || !safe.has(view) || opaque(view)) continue;
    add("theme", view.get("theme", true));
  }
  for (const card of dashboardCards(root))
    if (safe.has(card)) add("theme", card.get("theme", true));
  for (const node of navigationSlots(root, safe)) add("navigation", node);
  for (const { row, node } of dashboardCalls(root))
    if (safe.has(row)) add("action", node);
  return links.sort((a, b) => a.start - b.start);
}
