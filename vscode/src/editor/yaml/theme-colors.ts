import { isMap, isScalar } from "yaml";
import { configurationSections } from "../configuration/authoring/domains.ts";

function* entries(node: unknown) {
  if (!isMap(node) || node.tag || node.anchor || node.has("<<")) return;
  for (const { key, value } of node.items)
    if (
      isScalar(key) &&
      !key.tag &&
      !key.anchor &&
      typeof key.value === "string"
    )
      yield [key.value, value] as const;
}

function colorKey(name: string) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/i.test(name)) return false;
  return (
    /(?:^|-)(?:background|color(?:-light|-dark)?)$/.test(name) ||
    name.startsWith("ha-color-") ||
    /^codemirror-(?:atom|attribute|builtin|comment|def|keyword|meta|number|operator|property|qualifier|string|tag|type|variable)(?:-?\d+)?$/.test(
      name,
    )
  );
}

export function themeColorOffsets(root: unknown, area = "root"): Set<number> {
  const offsets = new Set<number>();
  function variables(node: unknown, modes = true) {
    for (const [name, value] of entries(node)) {
      if (modes && name === "modes") {
        for (const [mode, body] of entries(value))
          if (mode === "light" || mode === "dark") variables(body, false);
      } else if (
        colorKey(name) &&
        isScalar(value) &&
        !value.tag &&
        !value.anchor &&
        value.range
      )
        offsets.add(value.range[0]);
    }
  }

  if (area === "themes:named") {
    variables(root);
    return offsets;
  }
  const themes = new Set<unknown>();
  if (area === "themes") themes.add(root);
  else
    configurationSections(
      root,
      (domain, node) => {
        if (domain === "themes" && isMap(node)) themes.add(node);
      },
      area,
    );

  // The section reader also discovers shared mappings. Only reach a theme
  // through unanchored parents, at most homeassistant.packages.NAME.frontend.themes.
  function collect(node: unknown, depth: number) {
    if (themes.has(node)) {
      for (const [, body] of entries(node)) variables(body);
    } else if (depth) {
      for (const [, child] of entries(node))
        if (isMap(child)) collect(child, depth - 1);
    }
  }
  if (themes.size) collect(root, 5);
  return offsets;
}
