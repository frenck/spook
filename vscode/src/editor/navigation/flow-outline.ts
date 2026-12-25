import { isMap, isNode, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { readableKey } from "../home/domain-names.ts";
import { type OutlineItem, outlineItem } from "./outline-item.ts";

type Role = "step" | "trigger" | "condition" | "branch";

function label(node: unknown) {
  if (isScalar(node) && typeof node.value === "string")
    return node.value.trim().replace(/\s+/g, " ") || undefined;
}

function sections(map: YAMLMap, roles: Record<string, Role>): OutlineItem[] {
  const groups: OutlineItem[] = [];
  for (const { key, value } of map.items) {
    const field = label(key);
    if (
      !field ||
      !Object.hasOwn(roles, field) ||
      !isNode(key) ||
      !isNode(value)
    )
      continue;
    const role = roles[field];
    const name =
      field === "if"
        ? "Conditions"
        : ["action", "condition", "trigger"].includes(field)
          ? readableKey(field) + "s"
          : readableKey(field);
    groups.push(
      outlineItem(value, key, {
        name: t(name),
        kind: "group",
        children: rows(value, role),
      }),
    );
  }
  return groups;
}

function children(map: YAMLMap, field: string): OutlineItem[] {
  const value = map.get(field, true);
  switch (field) {
    case "if":
      return sections(map, { if: "condition", then: "step", else: "step" });
    case "choose":
      return [...rows(value, "branch"), ...sections(map, { default: "step" })];
    case "repeat":
      return isMap(value)
        ? sections(value, {
            while: "condition",
            until: "condition",
            sequence: "step",
          })
        : [];
    case "parallel":
      return rows(value, "step", true);
    case "sequence":
      return rows(value, "step");
    case "triggers":
    case "wait_for_trigger":
      return rows(value, "trigger");
    case "condition":
      if (isSeq(value) && !map.has("conditions"))
        return rows(value, "condition");
      return rows(map.get("conditions", true), "condition");
    case "and":
    case "or":
    case "not":
      return rows(value, "condition");
    default:
      return [];
  }
}

const fields = {
  trigger: ["trigger", "platform", "triggers"],
  condition: ["condition", "and", "or", "not"],
  step: [
    "action",
    "service",
    "service_template",
    "scene",
    "if",
    "choose",
    "repeat",
    "parallel",
    "sequence",
    "condition",
    "and",
    "or",
    "not",
    "wait_for_trigger",
    "wait_template",
    "set_conversation_response",
    "delay",
    "event",
    "variables",
    "stop",
    "device_id",
  ],
};

function rows(value: unknown, role: Role, parallel = false): OutlineItem[] {
  const items: OutlineItem[] = [];
  const nodes = isSeq(value) ? value.items : [value];
  for (const [index, node] of nodes.entries()) {
    // A parallel branch can be a bare list instead of a sequence action.
    if (parallel && isSeq(node)) {
      items.push(
        outlineItem(node, isNode(node.items[0]) ? node.items[0] : node, {
          name: t("Branch {0}", index + 1),
          kind: "group",
          children: rows(node, "step"),
        }),
      );
      continue;
    }
    if (role === "condition" && isScalar(node) && node.value != null) {
      items.push(
        outlineItem(node, node, { name: t("Template"), kind: "condition" }),
      );
      continue;
    }
    if (!isMap(node)) continue;
    const alias = caption(node.get("alias", true));
    const name = label(alias);
    if (role === "branch") {
      const first = node.items[0]?.key;
      if (!isNode(first)) continue;
      items.push(
        outlineItem(node, alias ?? first, {
          name: name ?? t("Option {0}", index + 1),
          kind: "group",
          children: sections(node, {
            conditions: "condition",
            sequence: "step",
          }),
        }),
      );
      continue;
    }
    const field = fields[role].find((key) => node.has(key));
    if (!field) continue;
    const key = node.items.find((pair) => label(pair.key) === field)?.key;
    const identifier = [
      "action",
      "service",
      "scene",
      "trigger",
      "platform",
      "condition",
      "event",
    ].includes(field)
      ? node.get(field, true)
      : undefined;
    const description =
      field === "condition" && isSeq(identifier) && !node.has("conditions")
        ? t("And")
        : (label(identifier) ??
          t(field === "device_id" ? "Device action" : readableKey(field)));
    const kind =
      role === "step" && fields.condition.includes(field) ? "condition" : role;
    const detail = name ? description : label(node.get("entity_id", true));
    items.push(
      outlineItem(
        node,
        alias ?? caption(identifier) ?? (isNode(key) ? key : node),
        {
          name: name ?? description,
          kind,
          children: children(node, field),
          detail,
        },
      ),
    );
  }
  return items;
}

function caption(candidate: unknown) {
  return isScalar(candidate) && label(candidate) ? candidate : undefined;
}

export function flowOutline(root: YAMLMap): OutlineItem[] {
  return sections(root, {
    triggers: "trigger",
    trigger: "trigger",
    conditions: "condition",
    condition: "condition",
    actions: "step",
    action: "step",
    sequence: "step",
  });
}

const metadata = new Set([
  "name",
  "description",
  "selector",
  "example",
  "required",
  "default",
  "advanced",
]);

export function scriptOutline(root: YAMLMap): OutlineItem[] {
  const items = flowOutline(root);
  for (const { key, value } of root.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      key.value !== "fields" ||
      !isMap(value) ||
      value.tag
    )
      continue;
    const inputs: OutlineItem[] = [];
    for (const { key: id, value: field } of value.items) {
      const name = label(id);
      if (!name || !isScalar(id) || id.tag || !isNode(field)) continue;
      const children: OutlineItem[] = [];
      // Link to the keys. Examples, defaults and selector settings can
      // contain arbitrary data and are never labels or nested steps.
      if (isMap(field) && !field.tag)
        for (const { key, value } of field.items) {
          if (
            !isScalar(key) ||
            key.tag ||
            typeof key.value !== "string" ||
            !metadata.has(key.value) ||
            !isNode(value)
          )
            continue;
          children.push(
            outlineItem(value, key, {
              name: t(readableKey(key.value)),
              kind: "group",
            }),
          );
        }
      inputs.push(outlineItem(field, id, { name, kind: "group", children }));
    }
    items.push(
      outlineItem(value, key, {
        name: t("Fields"),
        kind: "group",
        children: inputs,
      }),
    );
  }
  return items.sort((a, b) => a.start - b.start);
}
