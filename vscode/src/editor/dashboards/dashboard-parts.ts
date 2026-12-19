import type { FoldingRange } from "vscode";
import { outline } from "../navigation/outline.ts";
import type { OutlineItem } from "../navigation/outline-item.ts";

export type DashboardPart = {
  kind: "view" | "section" | "card" | "badge";
  name: string;
  detail?: string;
  breadcrumb: string;
  start: number;
  end: number;
  anchor: number;
};

export function dashboardParts(text: string) {
  const parts: DashboardPart[] = [];
  function visit(item: OutlineItem, breadcrumb: string) {
    const { kind, name, detail, start, end, selectionStart } = item;
    if (
      kind !== "view" &&
      kind !== "section" &&
      kind !== "card" &&
      kind !== "badge"
    )
      return;
    parts.push({
      kind,
      name,
      detail,
      breadcrumb,
      start,
      end,
      anchor: selectionStart,
    });
    const path = breadcrumb ? breadcrumb + " › " + name : name;
    for (const child of item.children) visit(child, path);
  }
  for (const view of outline(text, "dashboard")) visit(view, "");
  return parts;
}

export function partAt(parts: DashboardPart[], text: string, offset: number) {
  // A block collection's YAML range starts after its list marker.
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const prefix = /^[ \t]*(?:-[ \t]+)?/.exec(text.slice(line))![0];
  const cursor = Math.max(offset, line + prefix.length);
  // Parents precede children, so the last match is the innermost part.
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part.start <= cursor && cursor <= part.end) return part;
  }
}

// Fold only actual range starts. Giving editor.fold an arbitrary line could
// collapse the enclosing view when a card has no folding range of its own.
export function focusRanges(
  ranges: readonly FoldingRange[],
  start: number,
  end: number,
) {
  const fold: number[] = [];
  const unfold: number[] = [];
  for (const range of ranges) {
    if (range.end < start || range.start > end) fold.push(range.start);
    else unfold.push(range.start);
  }
  return { fold, unfold };
}
