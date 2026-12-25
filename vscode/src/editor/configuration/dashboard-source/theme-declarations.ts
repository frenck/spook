import { isMap, isScalar, type YAMLMap } from "yaml";

import { type Theme, themes } from "../../dashboards/dashboard-data.ts";
import { configurationSections } from "../authoring/domains.ts";

function plainMap(node: unknown): node is YAMLMap {
  return isMap(node) && !node.tag && !node.anchor && !node.has("<<");
}

export function* themeEntries(node: unknown) {
  if (!plainMap(node)) return;
  for (const { key, value } of node.items)
    if (
      isScalar(key) &&
      !key.tag &&
      !key.anchor &&
      typeof key.value === "string" &&
      !key.type?.startsWith("BLOCK_")
    )
      yield { name: key.value, value, range: key.range };
}

type Body = { name?: string; start: number; end: number; value: YAMLMap };

export function* themeBodies(
  root: unknown,
  area: string | undefined,
): Generator<Body> {
  if (!area || !plainMap(root)) return;
  if (area === "themes:named") {
    yield { value: root, start: 0, end: 0 };
    return;
  }
  const sections = new Set<unknown>();
  if (area === "themes") sections.add(root);
  else
    configurationSections(
      root,
      (domain, node) => {
        if (domain === "themes" && plainMap(node)) sections.add(node);
      },
      area,
    );

  // The section reader also discovers shared mappings. Only reach a theme
  // through unanchored parents, at most homeassistant.packages.NAME.frontend.themes.
  function* collect(node: unknown, depth: number): Generator<Body> {
    if (sections.has(node)) {
      for (const { name, value, range } of themeEntries(node))
        if (range && plainMap(value))
          yield { name, start: range[0], end: range[1], value };
    } else if (depth) {
      for (const { value } of themeEntries(node))
        if (isMap(value)) yield* collect(value, depth - 1);
    }
  }
  if (sections.size) yield* collect(root, 5);
}

// Project only the fields used for previews. Never resolve an alias or
// serialize arbitrary settings, which can include secrets.
function settings(node: YAMLMap, includeModes = true) {
  const result: Record<string, unknown> = {};
  for (const { name, value } of themeEntries(node)) {
    if (name === "primary-color")
      result[name] =
        isScalar(value) && !value.tag && !value.anchor ? value.value : "";
    if (name === "modes" && includeModes) {
      const modes: Record<string, unknown> = {};
      for (const mode of themeEntries(value))
        if (
          (mode.name === "light" || mode.name === "dark") &&
          plainMap(mode.value)
        )
          modes[mode.name] = settings(mode.value, false);
      result.modes = modes;
    }
  }
  return result;
}

export function themeDeclarations(
  root: unknown,
  area: string | undefined,
  path: string,
) {
  const result: (Theme & { start: number; end: number })[] = [];
  for (const { name, value, start, end } of themeBodies(root, area)) {
    const title =
      name ??
      path
        .split("/")
        .pop()!
        .replace(/\.ya?ml$/i, "");
    const [theme] = themes({ themes: { [title]: settings(value) } });
    if (theme) result.push({ ...theme, start, end });
  }
  return result;
}
