import { isMap, isScalar, visit, type YAMLMap } from "yaml";

import { mapping } from "../../protocol/values.ts";
import type { Scope } from "../home/platform-data.ts";
import { optionItem } from "./completion-items.ts";

type Device = {
  device_id: string;
  domain?: string;
  entity_id?: string;
  type?: string;
  subtype?: string;
};

function literal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[\p{L}\p{M}\p{N}_.+ /:-]{1,128}$/u.test(value) &&
    value.trim() === value
  );
}

export function deviceContext(
  root: YAMLMap,
  row: YAMLMap,
  field: string,
): Device | undefined {
  if (!isScalar(row.get(field, true))) return;
  let found = false;
  visit(root, {
    Collection(_, node) {
      if (node.tag || node.anchor) return visit.SKIP;
      if (!isMap(node)) return;
      if (
        node.has("<<") ||
        node.items.some(({ key }) => !isScalar(key) || key.tag || key.anchor)
      )
        return visit.SKIP;
      if (node === row) {
        found = true;
        return visit.BREAK;
      }
    },
  });
  if (
    !found ||
    ["condition", "trigger", "platform"].filter((key) => row.has(key))
      .length !== 1
  )
    return;
  const device: Partial<Device> = {};
  for (const key of [
    "trigger",
    "platform",
    "condition",
    "device_id",
    "domain",
    "entity_id",
    "type",
    "subtype",
  ] as const) {
    if (!row.has(key) || key === field) continue;
    const node = row.get(key, true);
    if (!isScalar(node) || node.tag || node.anchor || !literal(node.value))
      return;
    if (key !== "trigger" && key !== "platform" && key !== "condition")
      device[key] = node.value;
  }
  if (device.device_id) return { ...device, device_id: device.device_id };
}

export function deviceOptions(
  raw: unknown,
  scope: Scope,
  device: Device,
  field: "type" | "subtype",
  quote: string,
) {
  if (!Array.isArray(raw)) return [];
  const values = new Map<string, Set<string>>();
  for (const row of raw) {
    if (
      !mapping(row) ||
      !literal(row.domain) ||
      !/^[a-z0-9_]+$/.test(row.domain) ||
      !literal(row.type) ||
      (row.subtype !== undefined && !literal(row.subtype)) ||
      (row.entity_id !== undefined && !literal(row.entity_id)) ||
      Object.entries(device).some(([key, value]) => row[key] !== value) ||
      (scope === "trigger"
        ? row.condition !== undefined
        : row.platform !== undefined || row.trigger !== undefined) ||
      [row.platform, row.trigger, row.condition].some(
        (value) => value !== undefined && value !== "device",
      )
    )
      continue;
    const value = row[field];
    if (!literal(value)) continue;
    const domains = values.get(value) ?? new Set<string>();
    domains.add(row.domain);
    values.set(value, domains);
  }
  return [...values].map(([value, domains]) =>
    optionItem({ value, label: [...domains].join(", ") }, quote),
  );
}
