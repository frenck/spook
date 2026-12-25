import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { dashboardActions, dashboardCards } from "./dashboard-position.ts";
import { parseDashboard } from "./reference-source.ts";

type Link = { path: string; encoded?: string; start: number; end: number };
export type Route = Link & { title: string; fallback?: boolean };

const dashboard = /^[a-z0-9_-]+$/;
const segment = /^[\p{L}\p{M}\p{N}_-]+$/u;

function draft(text: string, parsed = parseDashboard(text)) {
  const { contents, errors, warnings } = parsed;
  if (
    !errors.length &&
    !warnings.length &&
    isMap(contents) &&
    !contents.has("strategy")
  )
    return contents;
}

function opaqueView(view: YAMLMap) {
  const type = view.get("type");
  return (
    view.has("strategy") ||
    (typeof type === "string" && type.startsWith("custom:"))
  );
}

type ViewRoute = { route: Route; view: YAMLMap; start: number; named: boolean };

function viewRoutes(
  root: YAMLMap | undefined,
  dashboardId?: string,
): ViewRoute[] {
  if (dashboardId !== undefined && !dashboard.test(dashboardId)) return [];
  const views = root?.get("views", true);
  if (!isSeq(views)) return [];
  const routes = new Map<string, ViewRoute | undefined>();
  const tokens = (views as YAMLSeq.Parsed).srcToken;
  for (const [index, view] of views.items.entries()) {
    if (!isMap(view)) continue;
    const named = view.get("path", true);
    const label = view.get("title", true);
    if (named && (!isScalar(named) || named.tag)) continue;
    const name = isScalar(named) ? named.value : undefined;
    if (name != null && typeof name !== "string") continue;
    const slug = name || String(index);
    if (!segment.test(slug) || slug === "hass-unused-entities") continue;

    // Home Assistant matches a segment against both a path and a view
    // index. Avoid jumping to either view on a collision.
    const path =
      dashboardId === undefined ? `/${slug}` : `/${dashboardId}/${slug}`;
    const number = Number(slug);
    if (
      opaqueView(view) ||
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
      isScalar(label) && !label.tag && typeof label.value === "string"
        ? label.value.trim()
        : "";
    const key = view.items[0]?.key;
    const selection = name ? named : title ? label : isScalar(key) ? key : view;
    if (!isScalar(selection) && !isMap(selection)) continue;
    const [start, end] = selection.range!;
    // A block mapping's range starts after its sequence marker.
    const dash = tokens?.items[index]?.start.find(
      (token) => token.type === "seq-item-ind",
    );
    routes.set(path, {
      route: {
        path,
        title: title || name || `View ${index + 1}`,
        start,
        end,
        ...(!name && !title && { fallback: true }),
      },
      view,
      start: dash ? dash.offset - dash.indent : view.range![0],
      named: Boolean(name),
    });
  }
  return [...routes.values()].filter((route) => route !== undefined);
}

export function dashboardRoutes(text: string, dashboardId: string): Route[] {
  return viewRoutes(draft(text), dashboardId).map(({ route }) => route);
}

function viewAt(text: string, offset: number, dashboardId: string) {
  const root = draft(text, parseDashboard(text, true));
  const views = root?.get("views", true);
  // An alias or merge may introduce a second copy of the selected path.
  if (
    !root ||
    root.has("<<") ||
    !isSeq(views) ||
    views.items.some(
      (view) =>
        !isMap(view) || view.has("<<") || isAlias(view.get("path", true)),
    )
  )
    return;
  return viewRoutes(root, dashboardId).find(({ start, view }) => {
    const end = view.range![1];
    return (
      start <= offset &&
      (offset < end || (offset === end && text[end - 1] !== "\n"))
    );
  });
}

// File dashboards have no verified saved version to compare indexes against.
export function configuredViewPath(
  text: string,
  offset: number,
  dashboardId: string,
): string | undefined {
  const current = viewAt(text, offset, dashboardId);
  if (!current?.named || !Number.isNaN(Number(current.view.get("path"))))
    return;
  return current.route.path;
}

export function savedViewPath(
  text: string,
  offset: number,
  savedText: string,
  dashboardId: string,
): string | undefined {
  const current = viewAt(text, offset, dashboardId);
  if (!current) return;
  const path = current.route.path;
  if (text === savedText) return path;
  const saved = viewRoutes(draft(savedText), dashboardId).find(
    (entry) => entry.route.path === path,
  );
  if (!saved || saved.named !== current.named) return;
  // An index alone cannot distinguish a moved view from its replacement.
  if (
    !current.named &&
    JSON.stringify(current.view) !== JSON.stringify(saved.view)
  )
    return;
  return path;
}

function* navigation(root: YAMLMap) {
  const views = root.get("views", true);
  if (isSeq(views))
    for (const view of views.items)
      if (isMap(view) && !opaqueView(view) && view.get("subview") === true)
        yield view.get("back_path", true);
  for (const action of dashboardActions(root, true))
    if (action.get("action") === "navigate")
      yield action.get("navigation_path", true);
  // Older area cards use a direct path until a tap action overrides it.
  for (const card of dashboardCards(root, true))
    if (card.get("type") === "area" && !card.get("tap_action"))
      yield card.get("navigation_path", true);
}

export function dashboardLinks(text: string): Link[] {
  const root = draft(text);
  return root ? navigationLinks(root) : [];
}

// A file can keep its views while configuration.yaml changes its URL.
export function dashboardIndex(
  text: string,
  dashboardId?: string,
  parsed = parseDashboard(text),
) {
  const root = draft(text, parsed);
  const views = root?.get("views", true);
  if (!root || !isSeq(views) || !views.items.every((view) => isMap(view)))
    return;
  return {
    routes: viewRoutes(root, dashboardId).map(({ route }) => route),
    links: navigationLinks(root),
  };
}

// The destination may be a dashboard that has never been opened in this editor.
export function dashboardLinkAt(
  text: string,
  offset: number,
): string | undefined {
  return dashboardIndex(text)?.links.find(
    ({ start, end }) => start <= offset && offset < end,
  )?.path;
}

// Keep the original URL spelling for edits. Decode only a single view
// segment, once. Reserved separators and malformed escapes stay unsupported.
export function navigationPath(value: string) {
  const raw = value.split(/[?#]/, 1)[0].replace(/\/$/, "");
  const [base, id, view, rest] = raw.split("/");
  if (base || !dashboard.test(id ?? "") || rest !== undefined) return;
  if (view === undefined) return { path: raw };
  let name: string;
  try {
    name = decodeURI(view);
  } catch {
    return;
  }
  if (!segment.test(name)) return;
  return {
    path: "/" + id + "/" + name,
    ...(view !== name && { encoded: raw }),
  };
}

function navigationLinks(root: YAMLMap) {
  const links: Link[] = [];
  for (const value of navigation(root)) {
    if (
      !isScalar(value) ||
      value.tag ||
      typeof value.value !== "string" ||
      !value.range
    )
      continue;
    if (!["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(value.type ?? ""))
      continue;
    const link = navigationPath(value.value);
    if (!link) continue;
    const [start, end] = value.range;
    links.push({ ...link, start, end });
  }
  return links.sort((a, b) => a.start - b.start);
}
