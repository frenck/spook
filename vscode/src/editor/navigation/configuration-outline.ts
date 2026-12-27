import { isMap, isNode, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { sectionDomain } from "../configuration/package-scope.ts";
import { isOneScript } from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import { parseYaml } from "../yaml/parse.ts";
import { flowOutline, scriptOutline } from "./flow-outline.ts";
import { trimOutline } from "./outline.ts";
import { type OutlineItem, outlineItem } from "./outline-item.ts";
import { templateOutline } from "./template-outline.ts";

function label(node: unknown) {
  if (
    isScalar<string>(node) &&
    !node.tag &&
    typeof node.value === "string" &&
    node.value.trim()
  )
    return node;
}

function flow(
  map: YAMLMap,
  fallback: string,
  structure: OutlineItem[],
  key?: unknown,
) {
  const alias = label(map.get("alias", true));
  const id = label(key) ?? label(map.get("id", true));
  const blueprint = map.get("blueprint", true);
  const name = isMap(blueprint)
    ? label(blueprint.get("name", true))
    : undefined;
  const title = alias ?? name ?? id;
  const item = outlineItem(map, title ?? label(map.items[0]?.key) ?? map, {
    name: title?.value ?? fallback,
    kind: "group",
    children: structure,
    detail: title !== id ? id?.value : undefined,
  });
  // A script ID lives outside the script mapping even when its alias is selected.
  if (isScalar(key) && key.range) item.start = key.range[0];
  return item;
}

function automations(node: unknown) {
  const items = isSeq(node) ? node.items : [node];
  return items.flatMap((item, index) =>
    isMap(item)
      ? [flow(item, t("Automation {0}", index + 1), flowOutline(item))]
      : [],
  );
}

function scripts(node: unknown) {
  if (!isMap(node)) return [];
  if (isOneScript(node)) return [flow(node, t("Script"), scriptOutline(node))];

  const items: OutlineItem[] = [];
  for (const { key, value } of node.items) {
    const id = label(key);
    if (!id || !isNode(value)) continue;
    items.push(
      isMap(value)
        ? flow(value, id.value, scriptOutline(value), id)
        : outlineItem(value, id, { name: id.value, kind: "group" }),
    );
  }
  return items;
}

function groups(
  node: unknown,
  level: "root" | "homeassistant" | "packages" | "package",
): OutlineItem[] {
  if (!isMap(node)) return [];
  const items: OutlineItem[] = [];
  for (const { key, value } of node.items) {
    const id = label(key);
    if (!id || !isNode(value)) continue;
    const domain = sectionDomain(id.value);
    let children: OutlineItem[] = [];
    if (level === "packages") children = groups(value, "package");
    else if (level === "homeassistant") {
      if (domain !== "packages") continue;
      children = groups(value, "packages");
    } else if (domain === "automation") children = automations(value);
    else if (domain === "script") children = scripts(value);
    else if (domain === "template") children = templateOutline(value);
    else if (level === "root" && domain === "homeassistant")
      children = groups(value, "homeassistant");
    items.push(
      outlineItem(value, id, { name: id.value, kind: "group", children }),
    );
  }
  return items;
}

function outlineOf(node: unknown, domain: string | undefined) {
  switch (domain) {
    case "automation":
      return automations(node);
    case "script":
      return scripts(node);
    case "template":
      return templateOutline(node);
    case "packages":
    case "homeassistant":
      return groups(node, domain);
    default:
      return groups(node, "root");
  }
}

export function configurationOutline(
  text: string,
  domain: string | undefined,
): OutlineItem[] {
  const { contents } = parseYaml(text, { customTags: placeholders });
  return trimOutline(text, outlineOf(contents, domain));
}
