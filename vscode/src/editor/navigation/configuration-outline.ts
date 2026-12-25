import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type YAMLMap,
} from "yaml";

import { t } from "../../i18n.ts";
import { placeholders } from "../configuration/tags.ts";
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
  const item = outlineItem(
    map,
    title ?? label(map.items[0]?.key) ?? map,
    title?.value ?? fallback,
    "group",
    structure,
    title !== id ? id?.value : undefined,
  );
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
  const sequence = node.get("sequence", true);
  const instance = node.get("use_blueprint", true);
  if (
    isScalar(node.get("alias", true)) ||
    isSeq(sequence) ||
    (isMap(sequence) && !sequence.has("sequence")) ||
    (isMap(instance) && instance.has("path"))
  )
    return [flow(node, t("Script"), scriptOutline(node))];

  const items: OutlineItem[] = [];
  for (const { key, value } of node.items) {
    const id = label(key);
    if (!id || !isNode(value)) continue;
    items.push(
      isMap(value)
        ? flow(value, id.value, scriptOutline(value), id)
        : outlineItem(value, id, id.value, "group"),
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
    const domain = id.value.split(" ")[0];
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
    items.push(outlineItem(value, id, id.value, "group", children));
  }
  return items;
}

export function configurationOutline(
  text: string,
  domain: string | undefined,
): OutlineItem[] {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    customTags: placeholders,
    prettyErrors: false,
    logLevel: "error",
  });
  const items =
    domain === "automation"
      ? automations(contents)
      : domain === "script"
        ? scripts(contents)
        : domain === "template"
          ? templateOutline(contents)
          : groups(
              contents,
              domain === "packages" || domain === "homeassistant"
                ? domain
                : "root",
            );
  return trimOutline(text, items);
}
