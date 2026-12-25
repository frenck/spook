import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { platforms } from "../configuration/authoring/template-keys.ts";
import { readableKey } from "../home/domain-names.ts";
import { flowOutline } from "./flow-outline.ts";
import { type OutlineItem, outlineItem } from "./outline-item.ts";

function literal(node: unknown) {
  if (
    isScalar<string>(node) &&
    node.range &&
    !node.tag &&
    typeof node.value === "string" &&
    node.value.trim() &&
    !/\{[{%#]/.test(node.value)
  )
    return node;
}

function entity(map: YAMLMap, fallback: string, instance?: YAMLMap) {
  const name = literal(map.get("name", true));
  const id = instance
    ? literal(instance.get("path", true))
    : literal(map.get("default_entity_id", true));
  const label = name ?? id ?? literal(map.get("unique_id", true));
  return outlineItem(map, label ?? literal(map.items[0]?.key) ?? map, {
    name: label?.value ?? fallback,
    kind: "entity",
    detail: name ? id?.value : undefined,
  });
}

function block(map: YAMLMap) {
  const instance = map.get("use_blueprint", true);
  if (isMap(instance) && !instance.tag)
    return [entity(map, t("Template blueprint"), instance)];

  const items: OutlineItem[] = [];
  for (const { key, value } of map.items) {
    const field = literal(key);
    if (
      !field ||
      !platforms.includes(field.value) ||
      !(isSeq(value) || isMap(value)) ||
      value.tag ||
      !value.range
    )
      continue;
    const title = readableKey(field.value);
    const rows = isSeq(value) ? value.items : [value];
    const children = rows.flatMap((row, index) =>
      isMap(row) && row.range && !row.tag
        ? [entity(row, `${t(title)} ${index + 1}`)]
        : [],
    );
    const name =
      field.value === "switch"
        ? "Switches"
        : field.value === "weather"
          ? "Weather"
          : title + "s";
    items.push(
      outlineItem(value, field, { name: t(name), kind: "group", children }),
    );
  }
  if (!items.length) return [];
  return [...items, ...flowOutline(map)].sort((a, b) => a.start - b.start);
}

export function templateOutline(node: unknown): OutlineItem[] {
  const blocks = isSeq(node) && !node.tag ? node.items : [node];
  return blocks.flatMap((row) =>
    isMap(row) && row.range && !row.tag ? block(row) : [],
  );
}
