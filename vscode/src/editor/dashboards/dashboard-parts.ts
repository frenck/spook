import type { FoldingRange } from "vscode";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { dashboardOutline } from "../navigation/dashboard-outline.ts";
import { trimOutline } from "../navigation/outline.ts";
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
  function visit(item: OutlineItem, breadcrumb: string, route?: string) {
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
      detail: route ? [detail, route].filter(Boolean).join(" · ") : detail,
      breadcrumb,
      start,
      end,
      anchor: selectionStart,
    });
    const parent = route ? name + " · " + route : name;
    const path = breadcrumb ? breadcrumb + " › " + parent : parent;
    for (const child of item.children) visit(child, path);
  }
  const { contents } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
  });
  if (!isMap(contents)) return [];
  // Associate paths by source position so skipped or malformed views cannot
  // shift a route onto a different view with the same title.
  const routes = new Map<number, string>();
  const views = contents.get("views", true);
  if (isSeq(views)) {
    for (const view of views.items) {
      if (!isMap(view) || !view.range) continue;
      const path = view.get("path", true);
      const title = view.get("title", true);
      if (
        isScalar(title) &&
        typeof title.value === "string" &&
        title.value.trim() &&
        isScalar(path) &&
        !path.tag &&
        typeof path.value === "string" &&
        title.value.trim() !== path.value &&
        /^[\p{L}\p{M}\p{N}_-]+$/u.test(path.value)
      )
        routes.set(view.range[0], "/" + path.value);
    }
  }
  for (const view of trimOutline(text, dashboardOutline(contents)))
    visit(view, "", routes.get(view.start));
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
