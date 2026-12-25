import { isMap, parseDocument } from "yaml";

import type { DocumentKind } from "../drafts/draft.ts";
import { dashboardOutline } from "./dashboard-outline.ts";
import { flowOutline, scriptOutline } from "./flow-outline.ts";
import type { OutlineItem } from "./outline-item.ts";

// Keep the recoverable part of an unfinished document navigable.
export function outline(
  text: string,
  kind: DocumentKind,
  { contents } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
  }),
): OutlineItem[] {
  if (!isMap(contents)) return [];
  const items =
    kind === "dashboard"
      ? dashboardOutline(contents)
      : kind === "script"
        ? scriptOutline(contents)
        : flowOutline(contents);
  return trimOutline(text, items);
}

export function trimOutline(text: string, items: OutlineItem[]) {
  function trim(item: OutlineItem) {
    // YAML collections often end at the start of the next sibling's line.
    while (item.end > item.selectionEnd && /\s/.test(text[item.end - 1]))
      item.end--;
    item.children.forEach(trim);
  }
  items.forEach(trim);
  return items;
}
