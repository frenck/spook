import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { cached } from "../home/cache.ts";

export type Dashboard = {
  path: string;
  title: string;
  icon?: string;
  editable: boolean;
};
export type Theme = {
  name: string;
  colors: { label: string; color: string }[];
  modes: string[];
};

function nameOf(value: unknown) {
  return typeof value === "string" && value.trim() && !/\p{Cc}/u.test(value)
    ? value
    : undefined;
}

export function dashboards(raw: unknown) {
  const result: Dashboard[] = [];
  if (!Array.isArray(raw)) return result;
  for (const entry of raw) {
    if (!mapping(entry)) continue;
    const path = nameOf(entry.url_path);
    if (!path || !/^[a-z0-9_-]+$/.test(path)) continue;
    result.push({
      path: "/" + path,
      title: nameOf(entry.title) ?? path,
      ...(nameOf(entry.icon) ? { icon: nameOf(entry.icon) } : {}),
      editable: entry.mode === "storage",
    });
  }
  return result;
}

type SavedView = { path: string; title: string };

function savedViews(raw: unknown): SavedView[] {
  if (!Array.isArray(raw) || raw.length > 500) return [];
  const views = new Map<string, SavedView | undefined>();
  for (const entry of raw) {
    if (!mapping(entry)) continue;
    const { path, title } = entry;
    if (
      typeof path !== "string" ||
      path.length > 400 ||
      [...path].length > 200 ||
      !/^\/[a-z0-9_-]+\/[\p{L}\p{M}\p{N}_-]+$/u.test(path) ||
      path.endsWith("/hass-unused-entities") ||
      typeof title !== "string" ||
      title.length > 240 ||
      [...title].length > 120 ||
      !title.trim() ||
      /[\p{Cc}\p{Cf}]/u.test(title)
    )
      continue;
    // Ambiguous paths cannot identify one view for a hover.
    views.set(path, views.has(path) ? undefined : { path, title });
  }
  return [...views.values()].filter((view) => view !== undefined);
}

export function themes(raw: unknown) {
  const result: Theme[] = [];
  if (!mapping(raw) || !mapping(raw.themes)) return result;
  for (const [name, theme] of Object.entries(raw.themes)) {
    if (!nameOf(name) || !mapping(theme)) continue;
    const modes = mapping(theme.modes) ? theme.modes : {};
    const available = ["light", "dark"].filter((mode) => mapping(modes[mode]));
    const colors: Theme["colors"] = [];
    for (const mode of available.length ? available : ["primary"]) {
      const settings = modes[mode];
      const color =
        (mapping(settings) ? settings["primary-color"] : undefined) ??
        theme["primary-color"];
      if (
        typeof color === "string" &&
        /^#([\da-f]{3}|[\da-f]{6})$/i.test(color)
      )
        colors.push({ label: mode[0].toUpperCase() + mode.slice(1), color });
    }
    result.push({ name, colors, modes: available });
  }
  return result;
}

// Keep the small, displayable part of each response on this connection only.
export function dashboardData(
  client: Pick<EditorClient, "request">,
  capabilities: readonly string[] = [],
) {
  function navigation() {
    return {
      routes: cached(async () => {
        if (!capabilities.includes("dashboard.routes")) return [];
        try {
          return savedViews(
            await client.request("spook/editor/dashboard_routes", {}),
          );
        } catch {
          return [];
        }
      }, 15_000),
      dashboards: cached(
        async () =>
          dashboards(await client.request("lovelace/dashboards/list")),
        15_000,
      ),
    };
  }
  let catalog = navigation();
  return {
    routes: () => catalog.routes(),
    dashboards: () => catalog.dashboards(),
    invalidate() {
      catalog = navigation();
    },
    themes: cached(
      async () => themes(await client.request("frontend/get_themes")),
      30_000,
    ),
  };
}
