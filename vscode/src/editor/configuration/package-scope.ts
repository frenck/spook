import { isMap } from "yaml";

import type { ConfigurationSource } from "./workspace.ts";

// A named directory puts the package name in the filename. A merged
// directory and an included packages map keep it one level above the domains.
export function flowContext({
  data,
  path,
}: Pick<ConfigurationSource, "data" | "path">) {
  const area = data.area(path);
  if (area === "packages" || area === "homeassistant") return area;
  return (
    data.domain(path) ??
    (area === "root" || area === "package" ? undefined : "fragment")
  );
}

export function* integrationMaps(root: unknown, context?: string) {
  if (!isMap(root) || root.tag) return;
  if (context !== "packages" && context !== "homeassistant") yield root;
  const home =
    context === "homeassistant" ? root : root.get("homeassistant", true);
  const packages =
    context === "packages"
      ? root
      : isMap(home) && !home.tag && home.get("packages", true);
  if (isMap(packages) && !packages.tag)
    for (const { value } of packages.items)
      if (isMap(value) && !value.tag) yield value;
}
