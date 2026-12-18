import type { Node } from "yaml";

export type OutlineItem = {
  kind:
    | "group"
    | "view"
    | "section"
    | "card"
    | "badge"
    | "entity"
    | "step"
    | "trigger"
    | "condition";
  name: string;
  detail?: string;
  children: OutlineItem[];
  start: number;
  end: number;
  selectionStart: number;
  selectionEnd: number;
};

function caption(text: string) {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > 100
    ? Array.from(line).slice(0, 99).join("") + "…"
    : line;
}

export function outlineItem(
  node: Node,
  selection: Node,
  name: string,
  kind: OutlineItem["kind"],
  children: OutlineItem[] = [],
  detail?: string,
): OutlineItem {
  // Both nodes come directly from the parsed document. A section's key
  // precedes its value, while a step's alias can be anywhere inside it.
  const [start, end] = node.range!;
  const [selectionStart, selectionEnd] = selection.range!;
  return {
    kind,
    name: caption(name) || kind,
    detail: detail && caption(detail),
    children,
    start: Math.min(start, selectionStart),
    end: Math.max(end, selectionEnd),
    selectionStart,
    selectionEnd,
  };
}
