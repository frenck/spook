import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import { dashboardActions, dashboardCards } from "./dashboard-position.ts";

type Link = { path: string; start: number; end: number };
export type Route = Link & { title: string };

const dashboard = /^[a-z0-9_-]+$/;
const segment = /^[\p{L}\p{M}\p{N}_-]+$/u;

function draft(text: string) {
  const { contents, errors } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
  });
  if (!errors.length && isMap(contents) && !contents.has("strategy"))
    return contents;
}

export function dashboardRoutes(text: string, dashboardId: string): Route[] {
  if (!dashboard.test(dashboardId)) return [];
  const views = draft(text)?.get("views", true);
  if (!isSeq(views)) return [];
  const routes = new Map<string, Route | undefined>();
  for (const [index, view] of views.items.entries()) {
    if (!isMap(view) || view.has("strategy")) continue;
    const named = view.get("path", true);
    const label = view.get("title", true);
    if (named && !isScalar(named)) continue;
    const name = isScalar(named) ? named.value : undefined;
    if (name != null && typeof name !== "string") continue;
    const slug = name || String(index);
    if (!segment.test(slug) || slug === "hass-unused-entities") continue;

    // Home Assistant matches a segment against both a path and a view
    // index. Avoid jumping to either view on a collision.
    const path = `/${dashboardId}/${slug}`;
    const number = Number(slug);
    if (
      routes.has(path) ||
      (Number.isInteger(number) &&
        number >= 0 &&
        number < views.items.length &&
        number !== index)
    ) {
      routes.set(path, undefined);
      continue;
    }

    const title =
      isScalar(label) && typeof label.value === "string"
        ? label.value.trim()
        : "";
    const key = view.items[0]?.key;
    const selection = name ? named : title ? label : isScalar(key) ? key : view;
    if (!isScalar(selection) && !isMap(selection)) continue;
    const [start, end] = selection.range!;
    routes.set(path, {
      path,
      title: title || name || `View ${index + 1}`,
      start,
      end,
    });
  }
  return [...routes.values()].filter((route) => route !== undefined);
}

function* navigation(root: YAMLMap) {
  const views = root.get("views", true);
  if (isSeq(views))
    for (const view of views.items)
      if (isMap(view) && view.get("subview") === true)
        yield view.get("back_path", true);
  for (const action of dashboardActions(root))
    if (action.get("action") === "navigate")
      yield action.get("navigation_path", true);
  // Older area cards use a direct path until a tap action overrides it.
  for (const card of dashboardCards(root))
    if (card.get("type") === "area" && !card.get("tap_action"))
      yield card.get("navigation_path", true);
}

export function dashboardLinks(text: string): Link[] {
  const root = draft(text);
  if (!root) return [];
  const links: Link[] = [];
  for (const value of navigation(root)) {
    if (!isScalar(value) || typeof value.value !== "string" || !value.range)
      continue;
    if (!["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(value.type ?? ""))
      continue;
    const path = value.value.split(/[?#]/, 1)[0];
    const [base, id, view, rest] = path.split("/");
    if (
      base ||
      !dashboard.test(id ?? "") ||
      rest !== undefined ||
      (view !== undefined && !segment.test(view))
    )
      continue;
    const [start, end] = value.range;
    links.push({ path, start, end });
  }
  return links.sort((a, b) => a.start - b.start);
}
