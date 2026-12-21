import { t } from "../../i18n.ts";
import { optionItem, type Suggestion } from "../completion/completion-items.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Theme } from "./dashboard-data.ts";
import { navigationPath, type Route } from "./dashboard-routes.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { targetItems } from "../targets/target-suggestions.ts";

export type DashboardReference =
  | { kind: "navigation"; routes: Route[]; overrides?: ReadonlySet<string> }
  | { kind: "theme"; themes?: readonly Theme[] }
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
    const items = new Map<string, Suggestion>();
    function add({ name, colors, modes }: Theme, local: boolean) {
      if ((hover && name !== hover) || items.has(name)) return;
      const source = local ? t("Local YAML") : t("Loaded in Home Assistant");
      const detail = [source, ...modes].join(" · ");
      items.set(name, {
        ...optionItem({ value: name }, quote),
        detail,
        card: {
          kind: "theme",
          title: name,
          value: detail,
          colors,
          description: local
            ? t(
                "This preview uses the local definition. Home Assistant may have a different version loaded.",
              )
            : undefined,
        },
      });
    }
    for (const theme of context.themes ?? []) add(theme, true);
    if (data && (!hover || !items.size)) {
      const loaded = await data.dashboard.themes().catch(() => []);
      for (const theme of loaded) add(theme, false);
    }
    return [...items.values()];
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
        value: path.includes("/", 1) ? t("View") : t("Dashboard"),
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
