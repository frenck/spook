import { mapping } from "../../protocol/values.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import type { Leaf } from "./tree/inventory.ts";

export type HomeMatch = {
  kind: TargetKind;
  id: string;
  name: string;
  partial: boolean;
};

export function homeMatches(
  value: unknown,
): { matches: HomeMatch[]; more: boolean } | undefined {
  if (
    !mapping(value) ||
    !Array.isArray(value.matches) ||
    value.matches.length > 100 ||
    typeof value.more !== "boolean"
  )
    return;
  const matches: HomeMatch[] = [];
  const seen = new Set<string>();
  for (const row of value.matches) {
    if (!mapping(row)) return;
    const { kind, id, name, partial } = row;
    if (
      kind !== "entity" &&
      kind !== "device" &&
      kind !== "area" &&
      kind !== "floor" &&
      kind !== "label"
    )
      return;
    const valid =
      kind === "entity"
        ? /^[a-z0-9_]+\.[a-z0-9_]+$/
        : /^[\p{L}\p{M}\p{N}_-]+$/u;
    if (
      typeof id !== "string" ||
      !valid.test(id) ||
      typeof name !== "string" ||
      !name.trim() ||
      /\p{Cc}/u.test(name) ||
      typeof partial !== "boolean"
    )
      return;
    const key = kind + ":" + id;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ kind, id, name: name.trim(), partial });
  }
  return { matches, more: value.more };
}

export function members(
  { kind, id }: HomeMatch,
  leaves: Iterable<Leaf>,
): Leaf[] {
  const result: Leaf[] = [];
  for (const leaf of leaves) {
    if (
      kind === "label"
        ? leaf.labels.includes(id)
        : leaf[kind === "entity" ? "id" : kind] === id
    )
      result.push(leaf);
  }
  return result;
}
