import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../home/action-catalog.ts";
import { cached } from "../home/cache.ts";

export type Dashboard = { path: string; title: string; editable: boolean };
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
      editable: entry.mode === "storage",
    });
  }
  return result;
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
export function dashboardData(client: Pick<EditorClient, "request">) {
  return {
    themes: cached(
      async () => themes(await client.request("frontend/get_themes")),
      30_000,
    ),
    dashboards: cached(
      async () => dashboards(await client.request("lovelace/dashboards/list")),
      15_000,
    ),
  };
}
