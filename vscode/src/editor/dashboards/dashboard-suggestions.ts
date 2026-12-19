import { optionItem, type Suggestion } from "../completion/completion-items.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Route } from "./dashboard-routes.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { targetItems } from "../targets/target-suggestions.ts";

export type DashboardReference =
  | { kind: "navigation"; routes: Route[] }
  | { kind: "theme" }
  | { kind: "registry"; target: TargetKind };

export async function dashboardSuggestions(
  data: HomeData,
  context: DashboardReference,
  quote: string,
  hover?: string,
): Promise<Suggestion[]> {
  if (hover === "") return [];
  if (context.kind === "registry")
    return targetItems(data, context.target, quote, undefined, hover);

  if (context.kind === "theme") {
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
  function add(path: string, title: string, view: boolean) {
    if (hover && path !== hover.split(/[?#]/, 1)[0]) return;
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
        value: view ? "View" : "Dashboard",
      },
    });
  }
  for (const route of context.routes) add(route.path, route.title, true);
  // A slow or unreachable home must not discard the local draft's views.
  if (!hover || !items.size) {
    for (const dashboard of await data.dashboard.dashboards().catch(() => []))
      add(dashboard.path, dashboard.title, false);
  }
  return [...items.values()];
}
