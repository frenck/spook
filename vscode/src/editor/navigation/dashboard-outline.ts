import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { type OutlineItem, outlineItem } from "./outline-item.ts";

type Part = "view" | "section" | "card" | "badge" | "entity";

const roles: Record<Part, string> = {
  view: "View",
  section: "Section",
  card: "Card",
  badge: "Badge",
  entity: "Entity",
};

function label(map: YAMLMap, ...keys: string[]) {
  for (const key of keys) {
    const node = map.get(key, true);
    if (!isScalar(node) || node.tag || typeof node.value !== "string") continue;
    const name = node.value.trim().replace(/\s+/gu, " ");
    if (name) return { node, name };
  }
}

// An alias, tag or merge can hide a custom type or strategy. Keep the
// outer label navigable without interpreting any of its options.
function opaque(map: YAMLMap) {
  const type = map.get("type", true);
  return (
    map.tag ||
    map.has("<<") ||
    (type !== undefined &&
      (!isScalar(type) ||
        type.tag ||
        typeof type.value !== "string" ||
        type.value.trimStart().startsWith("custom:")))
  );
}

function describe(map: YAMLMap, kind: Part, index: number) {
  const title =
    kind === "view"
      ? label(map, "title", "path")
      : opaque(map)
        ? label(map, "title", "name")
        : label(map, "title", "name", "heading", "entity");
  const type = label(map, "type");
  const role =
    kind === "view" && map.get("subview") === true
      ? t("Subview")
      : t(roles[kind]);
  const primary =
    title ??
    (kind === "card" || kind === "badge" || kind === "entity"
      ? type
      : undefined);
  const name = primary?.name ?? `${role} ${index + 1}`;
  const detail = [primary && role, type?.name !== name && type?.name]
    .filter(Boolean)
    .join(" · ");
  return outlineItem(
    map,
    primary?.node ??
      type?.node ??
      (isScalar(map.items[0]?.key) ? map.items[0].key : map),
    {
      name,
      kind,
      children: opaque(map) ? [] : children(map, kind),
      detail,
    },
  );
}

function entries(value: unknown, kind: Part) {
  const result: OutlineItem[] = [];
  if (!isSeq(value)) return result;
  for (const [index, item] of value.items.entries()) {
    if (isMap(item)) {
      if (!item.has("strategy")) result.push(describe(item, kind, index));
    } else if (
      (kind === "badge" || kind === "entity") &&
      isScalar(item) &&
      !item.tag &&
      typeof item.value === "string" &&
      item.value.trim()
    )
      result.push(outlineItem(item, item, { name: item.value.trim(), kind }));
  }
  return result;
}

function sidebarSections(view: YAMLMap, sidebar: unknown) {
  if (!isMap(sidebar) || sidebar.has("strategy") || opaque(sidebar)) return [];
  const type = view.get("type");
  // Without an explicit layout, a view defaults to sections unless it is
  // a panel or has a cards list without a sections list.
  if (
    type != null
      ? type !== "sections"
      : view.get("panel") === true ||
        (!view.has("sections") && view.has("cards"))
  )
    return [];
  const sections = sidebar.get("sections", true);
  if (!isSeq(sections)) return [];
  const result: OutlineItem[] = [];
  for (const [index, section] of sections.items.entries()) {
    if (
      !isMap(section) ||
      section.has("strategy") ||
      (section.has("type") && section.get("type") !== "grid")
    )
      continue;
    const item = describe(section, "section", index);
    item.name = t("Sidebar") + " › " + item.name;
    result.push(item);
  }
  return result;
}

function children(map: YAMLMap, kind: Part): OutlineItem[] {
  const result: OutlineItem[] = [];
  // Follow dashboard containers only. Custom options can hold arbitrary mappings.
  for (const { key, value } of map.items) {
    if (!isScalar(key)) continue;
    switch (key.value) {
      case "sections":
        if (kind === "view") result.push(...entries(value, "section"));
        break;
      case "sidebar":
        if (kind === "view") result.push(...sidebarSections(map, value));
        break;
      case "badges":
        if (kind === "view" || kind === "card")
          result.push(...entries(value, "badge"));
        break;
      case "cards":
        if (kind === "view" || kind === "section" || kind === "card")
          result.push(...entries(value, "card"));
        break;
      case "card":
        if (kind === "card" && isMap(value) && !value.has("strategy"))
          result.push(describe(value, "card", 0));
        break;
      case "header":
        if (
          kind === "view" &&
          isMap(value) &&
          !value.has("strategy") &&
          !opaque(value)
        ) {
          const card = value.get("card", true);
          if (isMap(card) && !card.has("strategy"))
            result.push(describe(card, "card", 0));
        }
        break;
      case "entities":
        if (kind === "card" || kind === "entity")
          result.push(...entries(value, "entity"));
        break;
    }
  }
  return result;
}

export function dashboardOutline(root: YAMLMap): OutlineItem[] {
  if (root.has("strategy") || root.has("<<") || root.tag) return [];
  return entries(root.get("views", true), "view");
}
