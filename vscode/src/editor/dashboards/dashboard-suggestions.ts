import { optionItem, type Suggestion } from "../completion/completion-items.ts";
import type { HomeData } from "../home/home-data.ts";
import { navigationPath, type Route } from "./dashboard-routes.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { targetItems } from "../targets/target-suggestions.ts";

export type DashboardReference =
  | { kind: "navigation"; routes: Route[]; overrides?: ReadonlySet<string> }
  | { kind: "theme" }
  | { kind: "registry"; target: TargetKind };

export async function dashboardSuggestions(
  data: HomeData | undefined,
  context: DashboardReference,
  quote: string,
  hover?: string,
): Promise<Suggestion[]> {
  if (hover === "") return [];
  if (context.kind === "registry")
    return data
      ? targetItems(data, context.target, quote, undefined, hover)
      : [];

  if (context.kind === "theme") {
    if (!data) return [];
    const themes = await data.dashboard.themes();
    return themes
      .filter(({ name }) => !hover || name === hover)
      .map(({ name, colors, modes }) => {
        const detail = modes.length ? modes.join(" · ") : "Dashboard theme";
        return {
          ...optionItem({ value: name }, quote),
          detail,
          card: {
            kind: "theme",
            title: name,
            value: colors.length ? undefined : detail,
            colors,
          },
        };
      });
  }

  const items = new Map<string, Suggestion>();
  const match = hover && navigationPath(hover)?.path;
  if (hover && !match) return [];
  function add(path: string, title: string) {
    if ((hover && path !== match) || items.has(path)) return;
    items.set(path, {
      kind: "option",
      label: path,
      detail: title,
      displayName: title,
      filterText: path + " " + title,
      description: path,
      card: {
        kind: "navigation",
        title,
        id: path,
        value: path.includes("/", 1) ? "View" : "Dashboard",
      },
    });
  }
  // A local dashboard replaces its whole saved view list, even if a draft
  // deleted every view. The dashboard root can still come from the home.
  const overrides = new Set(context.overrides);
  const root = (path: string) => "/" + path.split("/")[1];
  for (const route of context.routes) {
    overrides.add(root(route.path));
    add(route.path, route.title);
  }
  if (data && (!hover || !items.size)) {
    const [dashboards, views] = await Promise.all([
      match?.includes("/", 1)
        ? []
        : data.dashboard.dashboards().catch(() => []),
      match && (!match.includes("/", 1) || overrides.has(root(match)))
        ? []
        : data.dashboard.routes(),
    ]);
    for (const dashboard of dashboards) add(dashboard.path, dashboard.title);
    for (const view of views)
      if (!overrides.has(root(view.path))) add(view.path, view.title);
  }
  return [...items.values()];
}
