import type {
  dashboardIndex,
  Route,
} from "../../dashboards/dashboard-routes.ts";
import type { dashboardDeclarations } from "./dashboard-source.ts";

export function dashboardNavigation(
  declarations: ReturnType<typeof dashboardDeclarations>,
  index: (file: string) => ReturnType<typeof dashboardIndex>,
) {
  const routes: (Route & { file: string })[] = [];
  const links: (Pick<Route, "path" | "start" | "end"> & { file: string })[] =
    [];
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { file } of declarations) {
    if (seen.has(file)) ambiguous.add(file);
    seen.add(file);
  }
  for (const { file, path, title } of declarations) {
    if (ambiguous.has(file)) continue;
    const dashboard = index(file);
    if (!dashboard) continue;
    routes.push({ file, path, title, start: 0, end: 0 });
    for (const route of dashboard.routes)
      routes.push({ ...route, file, path: path + route.path });
    for (const link of dashboard.links) links.push({ ...link, file });
  }
  return {
    dashboardOverrides: new Set(declarations.map(({ path }) => path)),
    dashboardRoutes: () => routes,
    dashboardLinks: () => links,
  };
}
