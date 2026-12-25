import type { FoldingRange } from "vscode";
import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import { safeMaps } from "./reference-source.ts";
import { navigationPath } from "./dashboard-routes.ts";
import { dashboardOutline } from "../navigation/dashboard-outline.ts";
import { trimOutline } from "../navigation/outline.ts";
import type { OutlineItem } from "../navigation/outline-item.ts";
import { dashboardActions } from "./dashboard-position.ts";
import { dashboardCards } from "./layout.ts";

export type DashboardPart = {
  kind: "view" | "section" | "card" | "badge";
  name: string;
  detail?: string;
  search?: string;
  breadcrumb: string;
  start: number;
  end: number;
  anchor: number;
};

// Index only dashboard fields. In particular, keep Markdown content, service
// payloads, query strings and arbitrary custom options out of the picker.
function searchTerms(root: YAMLMap, parts: DashboardPart[]) {
  const safe = safeMaps(root);
  const terms: [number, string][] = [];
  function add(node: unknown, pattern: RegExp, path = false) {
    if (
      !isScalar(node) ||
      node.tag ||
      !node.range ||
      typeof node.value !== "string"
    )
      return;
    let value = path
      ? node.value.split(/[?#]/, 1)[0]
      : node.value.trim().replace(/\s+/gu, " ");
    if (path && value.includes("%")) value = navigationPath(value)?.path ?? "";
    if (value && value.length <= 255 && pattern.test(value))
      terms.push([node.range[0], value]);
  }
  const id = /^[a-z0-9_]+\.[a-z0-9_]+$/;
  function entities(value: unknown) {
    if (isSeq(value)) for (const item of value.items) add(item, id);
    else add(value, id);
  }
  function navigation(value: unknown) {
    add(value, /^\/[\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*\/?$/u, true);
  }
  const views = root.get("views", true);
  if (isSeq(views))
    for (const view of views.items) {
      if (!isMap(view) || !safe.has(view)) continue;
      entities(view.get("badges", true));
      if (view.get("subview") === true) navigation(view.get("back_path", true));
    }
  for (const card of dashboardCards(root, true)) {
    if (!safe.has(card)) continue;
    for (const field of ["title", "name", "heading"])
      add(card.get(field, true), /^[^{}\[\]]+$/);
    for (const field of ["entity", "entities", "badges"])
      entities(card.get(field, true));
    if (card.get("type") === "area" && !card.get("tap_action"))
      navigation(card.get("navigation_path", true));
  }
  for (const action of dashboardActions(root, true)) {
    if (!safe.has(action)) continue;
    const kind = action.get("action");
    add(action.get("action", true), /^[a-z-]+$/);
    if (kind === "navigate") navigation(action.get("navigation_path", true));
    if (kind === "more-info") entities(action.get("entity", true));
    if (kind !== "perform-action" && kind !== "call-service") continue;
    add(
      action.get(
        kind === "perform-action" ? "perform_action" : "service",
        true,
      ),
      id,
    );
    for (const field of ["target", "data", "service_data"]) {
      const target = action.get(field, true);
      if (isMap(target)) entities(target.get("entity_id", true));
    }
  }

  // Outline entries are in source order. A nested card also contributes
  // its terms to its enclosing stack, section and view.
  terms.sort(([a], [b]) => a - b);
  let first = 0;
  for (const part of parts) {
    while (first < terms.length && terms[first][0] < part.start) first++;
    const words = new Set<string>();
    for (let i = first; i < terms.length && terms[i][0] < part.end; i++) {
      const word = terms[i][1];
      if (word !== part.name) words.add(word);
    }
    if (words.size) part.search = [...words].join(" · ");
  }
}

export function dashboardParts(text: string, root?: YAMLMap) {
  return dashboardPartIndex(text, root).parts;
}

export function dashboardPartIndex(text: string, root?: YAMLMap) {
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
  const contents =
    root ??
    parseDocument(text, {
      stringKeys: true,
      prettyErrors: false,
    }).contents;
  if (!isMap(contents)) return { parts, generated: false };
  if (contents.has("strategy")) return { parts, generated: true };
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
  if (!root && parts.length) searchTerms(contents, parts);
  const generated =
    !parts.length &&
    isSeq(views) &&
    views.items.length > 0 &&
    views.items.every((view) => isMap(view) && view.has("strategy"));
  return { parts, generated };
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
